/* WhiskyBoss Everything — browser-html.js
 * 迷你瀏覽器引擎的 HTML 層：tokenizer（詞法分析）＋ tree construction
 * （建樹、錯誤回復）＋ serializer（序列化）＋字元參照（entities）。
 *
 * 設計目標：
 *  - 純 script、無模組、無外部相依，ES2019，可在 Node vm 中 headless 載入。
 *  - 載入時不依賴 B.dom（browser-dom.js）；只有 parse 系列函式在執行期
 *    才取用 B.dom。若執行期仍無 B.dom，則退回本檔內建的最小 DOM 節點
 *    實作（形狀與契約相同），讓引擎不至於整個掛掉。
 *  - 行為盡量貼近 HTML 標準的 tokenizer 與 tree construction 演算法，
 *    但這是教學/迷你引擎：adoption agency、foster parenting、active
 *    formatting elements 都是「簡化但可預測」的版本，差異寫在檔尾說明
 *    與各函式註解中。所有近似之處都刻意保持 deterministic。
 *
 * 對外 API（B.html）：
 *  tokenize(src) / tokenizeWithErrors(src)
 *  parse(src) / parseFragment(src, contextTag)
 *  serialize(node[, options]) / innerHTML(node) / outerHTML(node)
 *  escapeText / escapeAttr / decodeEntities / encodeEntities
 *  getElementsByTagName / getElementsByClassName / findFirst / findAll
 *  querySelectorAll / querySelector / walk / textContent / dumpTree
 *  validate(src)
 *  常數：VOID_ELEMENTS / RAW_TEXT_ELEMENTS / RCDATA_ELEMENTS /
 *        BLOCK_ELEMENTS / FORMATTING_ELEMENTS / HEADING_ELEMENTS /
 *        BOOLEAN_ATTRIBUTES / ENTITIES
 */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  var B = KOS.browser = KOS.browser || {};

  /* ================================================================
   * 一、元素分類常數
   * ================================================================ */

  function makeSet(list) {
    var s = new Set();
    for (var i = 0; i < list.length; i++) s.add(list[i]);
    return s;
  }
  function setFromString(str) {
    return makeSet(str.split(' '));
  }

  // 空元素（void elements）：永遠沒有子節點與結束標籤。
  var VOID_ELEMENTS = setFromString(
    'area base br col embed hr img input link meta param source track wbr'
  );

  // Raw text 元素：內容是純文字，不解析標籤、不解碼字元參照，
  // 只有對應的結束標籤能離開。script 另有 escaped 狀態（見 tokenizer）。
  var RAW_TEXT_ELEMENTS = setFromString(
    'script style iframe xmp noembed noframes'
  );

  // RCDATA 元素：不解析標籤，但解碼字元參照。
  var RCDATA_ELEMENTS = setFromString('title textarea');

  // 標題元素。
  var HEADING_ELEMENTS = setFromString('h1 h2 h3 h4 h5 h6');

  // Formatting elements：參與 active formatting elements 清單，
  // 誤巢狀時以簡化 adoption agency 重新開啟。
  var FORMATTING_ELEMENTS = setFromString(
    'a b big code em font i nobr s small strike strong tt u'
  );

  // 會關閉 <p> 的區塊級起始標籤（標準 "close a p element" 清單，
  // 加上常見區塊元素）。button scope 內的 p 會被這些標籤關閉。
  var BLOCK_ELEMENTS = setFromString(
    'address article aside blockquote center details dialog dir div dl ' +
    'fieldset figcaption figure footer form header hgroup hr main menu ' +
    'nav ol p pre section summary table ul'
  );

  // 特殊元素（special category）近似清單：adoption agency 與
  // generate-implied-end-tags 判斷「非一般元素」時使用。
  var SPECIAL_ELEMENTS = setFromString(
    'address applet area article aside base basefont bgsound blockquote ' +
    'body br button caption center col colgroup dd details dir div dl dt ' +
    'embed fieldset figcaption figure footer form frame frameset h1 h2 ' +
    'h3 h4 h5 h6 head header hgroup hr html iframe img input isindex li ' +
    'link listing main marquee menu meta nav noembed noframes noscript ' +
    'object ol p param plaintext pre script section select source style ' +
    'summary table tbody td template textarea tfoot th thead title tr ' +
    'track ul wbr xmp'
  );

  // Scope 邊界清單（has-an-element-in-scope 的不同 scope 變體）。
  var SCOPE_DEFAULT = setFromString(
    'applet caption html table td th marquee object template'
  );
  var SCOPE_LIST_ITEM = setFromString(
    'applet caption html table td th marquee object template ol ul'
  );
  var SCOPE_BUTTON = setFromString(
    'applet caption html table td th marquee object template button'
  );
  var SCOPE_TABLE = setFromString('html table template');
  var SCOPE_SELECT = setFromString(
    'applet caption html table td th marquee object template'
  );
  // select scope 是反過來的：除了 optgroup/option 外幾乎都是邊界，
  // 實作時以函式判斷，這裡保留集合供查詢。

  // Implied end tags：產生隱含結束標籤時可被自動關閉的元素。
  var IMPLIED_END_TAGS = setFromString(
    'dd dt li optgroup option p rb rp rt rtc'
  );
  var IMPLIED_END_TAGS_THOROUGH = setFromString(
    'caption colgroup dd dt li optgroup option p rb rp rt rtc tbody td ' +
    'tfoot th thead tr'
  );

  // 屬於 head 的元素：在 body 內容出現前路由進 <head>。
  var HEAD_ELEMENTS = setFromString(
    'base basefont bgsound link meta title noscript noframes script ' +
    'style template'
  );

  // 表格相關標籤群組。
  var TABLE_SECTION_ELEMENTS = setFromString('tbody thead tfoot');
  var TABLE_CELL_ELEMENTS = setFromString('td th');
  var TABLE_STRUCTURE_ELEMENTS = setFromString(
    'caption colgroup col tbody thead tfoot tr td th'
  );
  // 在表格上下文中「合法」的子元素；其餘要 foster parenting。
  var TABLE_ALLOWED_CHILDREN = setFromString(
    'caption colgroup tbody thead tfoot tr style script template input form'
  );
  var TABLE_SECTION_ALLOWED = setFromString('tr style script template');
  var TABLE_ROW_ALLOWED = setFromString('td th style script template');

  // Boolean attributes：序列化時若值為空字串或等於屬性名，只輸出屬性名。
  var BOOLEAN_ATTRIBUTES = setFromString(
    'allowfullscreen async autofocus autoplay checked compact controls ' +
    'declare default defaultchecked defaultmuted defaultselected defer ' +
    'disabled enabled formnovalidate hidden indeterminate inert ismap ' +
    'itemscope loop multiple muted nohref noresize noshade novalidate ' +
    'nowrap open pauseonexit readonly required reversed scoped seamless ' +
    'selected sortable truespeed visible'
  );

  // 序列化時不跳脫內容的元素（raw text 類 + plaintext）。
  var SERIALIZE_RAW_ELEMENTS = setFromString(
    'script style iframe xmp noembed noframes plaintext noscript'
  );

  // 預設不保留前導換行的元素（第一個換行字元被吃掉）。
  var NEWLINE_STRIP_ELEMENTS = setFromString('pre textarea listing');

  // 棄用但仍需支援的舊元素（解析照常，validate 會警告）。
  var DEPRECATED_ELEMENTS = setFromString(
    'acronym applet basefont bgsound big blink center dir font frame ' +
    'frameset isindex keygen listing marquee menuitem nobr noembed ' +
    'noframes param plaintext rb rtc spacer strike tt xmp'
  );

  // 已知 HTML 元素名（validate 用來提示未知標籤；自訂元素含連字號放行）。
  var KNOWN_ELEMENTS = setFromString(
    'a abbr address area article aside audio b base bdi bdo blockquote ' +
    'body br button canvas caption cite code col colgroup data datalist ' +
    'dd del details dfn dialog div dl dt em embed fieldset figcaption ' +
    'figure footer form h1 h2 h3 h4 h5 h6 head header hgroup hr html i ' +
    'iframe img input ins kbd label legend li link main map mark menu ' +
    'meta meter nav noscript object ol optgroup option output p picture ' +
    'portal pre progress q rp rt ruby s samp script search section select ' +
    'slot small source span strong style sub summary sup table tbody td ' +
    'template textarea tfoot th thead time title tr track u ul var video ' +
    'wbr svg math path circle rect line polyline polygon ellipse g defs ' +
    'use symbol text desc'
  );

  // SVG/MathML 中常見的自閉合元素：本引擎不做 foreign content 切換，
  // 但對這些標籤尊重 self-closing 斜線，避免整棵樹被吞掉。
  var FOREIGN_SELF_CLOSING = setFromString(
    'path circle rect line polyline polygon ellipse use stop ' +
    'feGaussianBlur feOffset feBlend feColorMatrix feComposite'
  );

  /* ================================================================
   * 二、小工具
   * ================================================================ */

  function isWhitespace(ch) {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\f' ||
      ch === '\r';
  }
  function isAsciiAlpha(ch) {
    return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
  }
  function isAsciiAlnum(ch) {
    return isAsciiAlpha(ch) || (ch >= '0' && ch <= '9');
  }
  function isAsciiDigit(ch) {
    return ch >= '0' && ch <= '9';
  }
  function isHexDigit(ch) {
    return isAsciiDigit(ch) || (ch >= 'a' && ch <= 'f') ||
      (ch >= 'A' && ch <= 'F');
  }
  function isAllWhitespace(str) {
    for (var i = 0; i < str.length; i++) {
      if (!isWhitespace(str[i])) return false;
    }
    return str.length > 0;
  }
  function lower(str) {
    return String(str).toLowerCase();
  }
  function lowerAsciiChar(ch) {
    return (ch >= 'A' && ch <= 'Z')
      ? String.fromCharCode(ch.charCodeAt(0) + 32) : ch;
  }
  function trimWs(str) {
    return String(str).replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
  }
  function collapseWs(str) {
    return String(str).replace(/[\t\n\f\r ]+/g, ' ');
  }
  function startsWith(str, prefix) {
    return str.slice(0, prefix.length) === prefix;
  }
  function repeatStr(str, n) {
    var out = '';
    for (var i = 0; i < n; i++) out += str;
    return out;
  }
  function clamp(n, lo, hi) {
    return n < lo ? lo : (n > hi ? hi : n);
  }

  // Windows-1252 對照表：數字字元參照落在 0x80–0x9F 時，
  // 標準要求映射到這些字元（例如 &#150; 是 en dash 不是控制字元）。
  var NUMERIC_REF_REPLACEMENTS = {
    0x80: 0x20AC, 0x82: 0x201A, 0x83: 0x0192, 0x84: 0x201E,
    0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02C6,
    0x89: 0x2030, 0x8A: 0x0160, 0x8B: 0x2039, 0x8C: 0x0152,
    0x8E: 0x017D, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201C,
    0x94: 0x201D, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
    0x98: 0x02DC, 0x99: 0x2122, 0x9A: 0x0161, 0x9B: 0x203A,
    0x9C: 0x0153, 0x9E: 0x017E, 0x9F: 0x0178
  };

  function codePointToString(cp) {
    if (cp <= 0xFFFF) return String.fromCharCode(cp);
    cp -= 0x10000;
    return String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
  }

  // 把數字字元參照的碼點正規化：0、代理區、超界 → U+FFFD；
  // C1 控制區走 Windows-1252 對照；其餘控制字元原樣保留（標準如此）。
  function normalizeNumericRef(cp) {
    if (cp === 0) return '\uFFFD';
    if (cp > 0x10FFFF) return '\uFFFD';
    if (cp >= 0xD800 && cp <= 0xDFFF) return '\uFFFD';
    if (Object.prototype.hasOwnProperty.call(NUMERIC_REF_REPLACEMENTS, cp)) {
      return codePointToString(NUMERIC_REF_REPLACEMENTS[cp]);
    }
    return codePointToString(cp);
  }

  /* ================================================================
   * 三、命名實體表（HTML 標準命名字元參照全表）
   * 鍵包含帶分號的正式名稱，以及 106 個歷史遺留「可省略分號」名稱
   * （例如 "amp" 與 "amp;" 都是鍵）。值可為兩個碼點（例如某些
   * 數學符號加 combining 字元）。表由標準資料產生，勿手改。
   * ================================================================ */
  var ENTITIES = {
    "Aacute": "Á",
    "aacute": "á",
    "Aacute;": "Á",
    "aacute;": "á",
    "Abreve;": "Ă",
    "abreve;": "ă",
    "ac;": "∾",
    "acd;": "∿",
    "acE;": "∾̳",
    "Acirc": "Â",
    "acirc": "â",
    "Acirc;": "Â",
    "acirc;": "â",
    "acute": "´",
    "acute;": "´",
    "Acy;": "А",
    "acy;": "а",
    "AElig": "Æ",
    "aelig": "æ",
    "AElig;": "Æ",
    "aelig;": "æ",
    "af;": "⁡",
    "Afr;": "𝔄",
    "afr;": "𝔞",
    "Agrave": "À",
    "agrave": "à",
    "Agrave;": "À",
    "agrave;": "à",
    "alefsym;": "ℵ",
    "aleph;": "ℵ",
    "Alpha;": "Α",
    "alpha;": "α",
    "Amacr;": "Ā",
    "amacr;": "ā",
    "amalg;": "⨿",
    "AMP": "&",
    "amp": "&",
    "AMP;": "&",
    "amp;": "&",
    "And;": "⩓",
    "and;": "∧",
    "andand;": "⩕",
    "andd;": "⩜",
    "andslope;": "⩘",
    "andv;": "⩚",
    "ang;": "∠",
    "ange;": "⦤",
    "angle;": "∠",
    "angmsd;": "∡",
    "angmsdaa;": "⦨",
    "angmsdab;": "⦩",
    "angmsdac;": "⦪",
    "angmsdad;": "⦫",
    "angmsdae;": "⦬",
    "angmsdaf;": "⦭",
    "angmsdag;": "⦮",
    "angmsdah;": "⦯",
    "angrt;": "∟",
    "angrtvb;": "⊾",
    "angrtvbd;": "⦝",
    "angsph;": "∢",
    "angst;": "Å",
    "angzarr;": "⍼",
    "Aogon;": "Ą",
    "aogon;": "ą",
    "Aopf;": "𝔸",
    "aopf;": "𝕒",
    "ap;": "≈",
    "apacir;": "⩯",
    "apE;": "⩰",
    "ape;": "≊",
    "apid;": "≋",
    "apos;": "'",
    "ApplyFunction;": "⁡",
    "approx;": "≈",
    "approxeq;": "≊",
    "Aring": "Å",
    "aring": "å",
    "Aring;": "Å",
    "aring;": "å",
    "Ascr;": "𝒜",
    "ascr;": "𝒶",
    "Assign;": "≔",
    "ast;": "*",
    "asymp;": "≈",
    "asympeq;": "≍",
    "Atilde": "Ã",
    "atilde": "ã",
    "Atilde;": "Ã",
    "atilde;": "ã",
    "Auml": "Ä",
    "auml": "ä",
    "Auml;": "Ä",
    "auml;": "ä",
    "awconint;": "∳",
    "awint;": "⨑",
    "backcong;": "≌",
    "backepsilon;": "϶",
    "backprime;": "‵",
    "backsim;": "∽",
    "backsimeq;": "⋍",
    "Backslash;": "∖",
    "Barv;": "⫧",
    "barvee;": "⊽",
    "Barwed;": "⌆",
    "barwed;": "⌅",
    "barwedge;": "⌅",
    "bbrk;": "⎵",
    "bbrktbrk;": "⎶",
    "bcong;": "≌",
    "Bcy;": "Б",
    "bcy;": "б",
    "bdquo;": "„",
    "becaus;": "∵",
    "Because;": "∵",
    "because;": "∵",
    "bemptyv;": "⦰",
    "bepsi;": "϶",
    "bernou;": "ℬ",
    "Bernoullis;": "ℬ",
    "Beta;": "Β",
    "beta;": "β",
    "beth;": "ℶ",
    "between;": "≬",
    "Bfr;": "𝔅",
    "bfr;": "𝔟",
    "bigcap;": "⋂",
    "bigcirc;": "◯",
    "bigcup;": "⋃",
    "bigodot;": "⨀",
    "bigoplus;": "⨁",
    "bigotimes;": "⨂",
    "bigsqcup;": "⨆",
    "bigstar;": "★",
    "bigtriangledown;": "▽",
    "bigtriangleup;": "△",
    "biguplus;": "⨄",
    "bigvee;": "⋁",
    "bigwedge;": "⋀",
    "bkarow;": "⤍",
    "blacklozenge;": "⧫",
    "blacksquare;": "▪",
    "blacktriangle;": "▴",
    "blacktriangledown;": "▾",
    "blacktriangleleft;": "◂",
    "blacktriangleright;": "▸",
    "blank;": "␣",
    "blk12;": "▒",
    "blk14;": "░",
    "blk34;": "▓",
    "block;": "█",
    "bne;": "=⃥",
    "bnequiv;": "≡⃥",
    "bNot;": "⫭",
    "bnot;": "⌐",
    "Bopf;": "𝔹",
    "bopf;": "𝕓",
    "bot;": "⊥",
    "bottom;": "⊥",
    "bowtie;": "⋈",
    "boxbox;": "⧉",
    "boxDL;": "╗",
    "boxDl;": "╖",
    "boxdL;": "╕",
    "boxdl;": "┐",
    "boxDR;": "╔",
    "boxDr;": "╓",
    "boxdR;": "╒",
    "boxdr;": "┌",
    "boxH;": "═",
    "boxh;": "─",
    "boxHD;": "╦",
    "boxHd;": "╤",
    "boxhD;": "╥",
    "boxhd;": "┬",
    "boxHU;": "╩",
    "boxHu;": "╧",
    "boxhU;": "╨",
    "boxhu;": "┴",
    "boxminus;": "⊟",
    "boxplus;": "⊞",
    "boxtimes;": "⊠",
    "boxUL;": "╝",
    "boxUl;": "╜",
    "boxuL;": "╛",
    "boxul;": "┘",
    "boxUR;": "╚",
    "boxUr;": "╙",
    "boxuR;": "╘",
    "boxur;": "└",
    "boxV;": "║",
    "boxv;": "│",
    "boxVH;": "╬",
    "boxVh;": "╫",
    "boxvH;": "╪",
    "boxvh;": "┼",
    "boxVL;": "╣",
    "boxVl;": "╢",
    "boxvL;": "╡",
    "boxvl;": "┤",
    "boxVR;": "╠",
    "boxVr;": "╟",
    "boxvR;": "╞",
    "boxvr;": "├",
    "bprime;": "‵",
    "Breve;": "˘",
    "breve;": "˘",
    "brvbar": "¦",
    "brvbar;": "¦",
    "Bscr;": "ℬ",
    "bscr;": "𝒷",
    "bsemi;": "⁏",
    "bsim;": "∽",
    "bsime;": "⋍",
    "bsol;": "\\",
    "bsolb;": "⧅",
    "bsolhsub;": "⟈",
    "bull;": "•",
    "bullet;": "•",
    "bump;": "≎",
    "bumpE;": "⪮",
    "bumpe;": "≏",
    "Bumpeq;": "≎",
    "bumpeq;": "≏",
    "Cacute;": "Ć",
    "cacute;": "ć",
    "Cap;": "⋒",
    "cap;": "∩",
    "capand;": "⩄",
    "capbrcup;": "⩉",
    "capcap;": "⩋",
    "capcup;": "⩇",
    "capdot;": "⩀",
    "CapitalDifferentialD;": "ⅅ",
    "caps;": "∩︀",
    "caret;": "⁁",
    "caron;": "ˇ",
    "Cayleys;": "ℭ",
    "ccaps;": "⩍",
    "Ccaron;": "Č",
    "ccaron;": "č",
    "Ccedil": "Ç",
    "ccedil": "ç",
    "Ccedil;": "Ç",
    "ccedil;": "ç",
    "Ccirc;": "Ĉ",
    "ccirc;": "ĉ",
    "Cconint;": "∰",
    "ccups;": "⩌",
    "ccupssm;": "⩐",
    "Cdot;": "Ċ",
    "cdot;": "ċ",
    "cedil": "¸",
    "cedil;": "¸",
    "Cedilla;": "¸",
    "cemptyv;": "⦲",
    "cent": "¢",
    "cent;": "¢",
    "CenterDot;": "·",
    "centerdot;": "·",
    "Cfr;": "ℭ",
    "cfr;": "𝔠",
    "CHcy;": "Ч",
    "chcy;": "ч",
    "check;": "✓",
    "checkmark;": "✓",
    "Chi;": "Χ",
    "chi;": "χ",
    "cir;": "○",
    "circ;": "ˆ",
    "circeq;": "≗",
    "circlearrowleft;": "↺",
    "circlearrowright;": "↻",
    "circledast;": "⊛",
    "circledcirc;": "⊚",
    "circleddash;": "⊝",
    "CircleDot;": "⊙",
    "circledR;": "®",
    "circledS;": "Ⓢ",
    "CircleMinus;": "⊖",
    "CirclePlus;": "⊕",
    "CircleTimes;": "⊗",
    "cirE;": "⧃",
    "cire;": "≗",
    "cirfnint;": "⨐",
    "cirmid;": "⫯",
    "cirscir;": "⧂",
    "ClockwiseContourIntegral;": "∲",
    "CloseCurlyDoubleQuote;": "”",
    "CloseCurlyQuote;": "’",
    "clubs;": "♣",
    "clubsuit;": "♣",
    "Colon;": "∷",
    "colon;": ":",
    "Colone;": "⩴",
    "colone;": "≔",
    "coloneq;": "≔",
    "comma;": ",",
    "commat;": "@",
    "comp;": "∁",
    "compfn;": "∘",
    "complement;": "∁",
    "complexes;": "ℂ",
    "cong;": "≅",
    "congdot;": "⩭",
    "Congruent;": "≡",
    "Conint;": "∯",
    "conint;": "∮",
    "ContourIntegral;": "∮",
    "Copf;": "ℂ",
    "copf;": "𝕔",
    "coprod;": "∐",
    "Coproduct;": "∐",
    "COPY": "©",
    "copy": "©",
    "COPY;": "©",
    "copy;": "©",
    "copysr;": "℗",
    "CounterClockwiseContourIntegral;": "∳",
    "crarr;": "↵",
    "Cross;": "⨯",
    "cross;": "✗",
    "Cscr;": "𝒞",
    "cscr;": "𝒸",
    "csub;": "⫏",
    "csube;": "⫑",
    "csup;": "⫐",
    "csupe;": "⫒",
    "ctdot;": "⋯",
    "cudarrl;": "⤸",
    "cudarrr;": "⤵",
    "cuepr;": "⋞",
    "cuesc;": "⋟",
    "cularr;": "↶",
    "cularrp;": "⤽",
    "Cup;": "⋓",
    "cup;": "∪",
    "cupbrcap;": "⩈",
    "CupCap;": "≍",
    "cupcap;": "⩆",
    "cupcup;": "⩊",
    "cupdot;": "⊍",
    "cupor;": "⩅",
    "cups;": "∪︀",
    "curarr;": "↷",
    "curarrm;": "⤼",
    "curlyeqprec;": "⋞",
    "curlyeqsucc;": "⋟",
    "curlyvee;": "⋎",
    "curlywedge;": "⋏",
    "curren": "¤",
    "curren;": "¤",
    "curvearrowleft;": "↶",
    "curvearrowright;": "↷",
    "cuvee;": "⋎",
    "cuwed;": "⋏",
    "cwconint;": "∲",
    "cwint;": "∱",
    "cylcty;": "⌭",
    "Dagger;": "‡",
    "dagger;": "†",
    "daleth;": "ℸ",
    "Darr;": "↡",
    "dArr;": "⇓",
    "darr;": "↓",
    "dash;": "‐",
    "Dashv;": "⫤",
    "dashv;": "⊣",
    "dbkarow;": "⤏",
    "dblac;": "˝",
    "Dcaron;": "Ď",
    "dcaron;": "ď",
    "Dcy;": "Д",
    "dcy;": "д",
    "DD;": "ⅅ",
    "dd;": "ⅆ",
    "ddagger;": "‡",
    "ddarr;": "⇊",
    "DDotrahd;": "⤑",
    "ddotseq;": "⩷",
    "deg": "°",
    "deg;": "°",
    "Del;": "∇",
    "Delta;": "Δ",
    "delta;": "δ",
    "demptyv;": "⦱",
    "dfisht;": "⥿",
    "Dfr;": "𝔇",
    "dfr;": "𝔡",
    "dHar;": "⥥",
    "dharl;": "⇃",
    "dharr;": "⇂",
    "DiacriticalAcute;": "´",
    "DiacriticalDot;": "˙",
    "DiacriticalDoubleAcute;": "˝",
    "DiacriticalGrave;": "`",
    "DiacriticalTilde;": "˜",
    "diam;": "⋄",
    "Diamond;": "⋄",
    "diamond;": "⋄",
    "diamondsuit;": "♦",
    "diams;": "♦",
    "die;": "¨",
    "DifferentialD;": "ⅆ",
    "digamma;": "ϝ",
    "disin;": "⋲",
    "div;": "÷",
    "divide": "÷",
    "divide;": "÷",
    "divideontimes;": "⋇",
    "divonx;": "⋇",
    "DJcy;": "Ђ",
    "djcy;": "ђ",
    "dlcorn;": "⌞",
    "dlcrop;": "⌍",
    "dollar;": "$",
    "Dopf;": "𝔻",
    "dopf;": "𝕕",
    "Dot;": "¨",
    "dot;": "˙",
    "DotDot;": "⃜",
    "doteq;": "≐",
    "doteqdot;": "≑",
    "DotEqual;": "≐",
    "dotminus;": "∸",
    "dotplus;": "∔",
    "dotsquare;": "⊡",
    "doublebarwedge;": "⌆",
    "DoubleContourIntegral;": "∯",
    "DoubleDot;": "¨",
    "DoubleDownArrow;": "⇓",
    "DoubleLeftArrow;": "⇐",
    "DoubleLeftRightArrow;": "⇔",
    "DoubleLeftTee;": "⫤",
    "DoubleLongLeftArrow;": "⟸",
    "DoubleLongLeftRightArrow;": "⟺",
    "DoubleLongRightArrow;": "⟹",
    "DoubleRightArrow;": "⇒",
    "DoubleRightTee;": "⊨",
    "DoubleUpArrow;": "⇑",
    "DoubleUpDownArrow;": "⇕",
    "DoubleVerticalBar;": "∥",
    "DownArrow;": "↓",
    "Downarrow;": "⇓",
    "downarrow;": "↓",
    "DownArrowBar;": "⤓",
    "DownArrowUpArrow;": "⇵",
    "DownBreve;": "̑",
    "downdownarrows;": "⇊",
    "downharpoonleft;": "⇃",
    "downharpoonright;": "⇂",
    "DownLeftRightVector;": "⥐",
    "DownLeftTeeVector;": "⥞",
    "DownLeftVector;": "↽",
    "DownLeftVectorBar;": "⥖",
    "DownRightTeeVector;": "⥟",
    "DownRightVector;": "⇁",
    "DownRightVectorBar;": "⥗",
    "DownTee;": "⊤",
    "DownTeeArrow;": "↧",
    "drbkarow;": "⤐",
    "drcorn;": "⌟",
    "drcrop;": "⌌",
    "Dscr;": "𝒟",
    "dscr;": "𝒹",
    "DScy;": "Ѕ",
    "dscy;": "ѕ",
    "dsol;": "⧶",
    "Dstrok;": "Đ",
    "dstrok;": "đ",
    "dtdot;": "⋱",
    "dtri;": "▿",
    "dtrif;": "▾",
    "duarr;": "⇵",
    "duhar;": "⥯",
    "dwangle;": "⦦",
    "DZcy;": "Џ",
    "dzcy;": "џ",
    "dzigrarr;": "⟿",
    "Eacute": "É",
    "eacute": "é",
    "Eacute;": "É",
    "eacute;": "é",
    "easter;": "⩮",
    "Ecaron;": "Ě",
    "ecaron;": "ě",
    "ecir;": "≖",
    "Ecirc": "Ê",
    "ecirc": "ê",
    "Ecirc;": "Ê",
    "ecirc;": "ê",
    "ecolon;": "≕",
    "Ecy;": "Э",
    "ecy;": "э",
    "eDDot;": "⩷",
    "Edot;": "Ė",
    "eDot;": "≑",
    "edot;": "ė",
    "ee;": "ⅇ",
    "efDot;": "≒",
    "Efr;": "𝔈",
    "efr;": "𝔢",
    "eg;": "⪚",
    "Egrave": "È",
    "egrave": "è",
    "Egrave;": "È",
    "egrave;": "è",
    "egs;": "⪖",
    "egsdot;": "⪘",
    "el;": "⪙",
    "Element;": "∈",
    "elinters;": "⏧",
    "ell;": "ℓ",
    "els;": "⪕",
    "elsdot;": "⪗",
    "Emacr;": "Ē",
    "emacr;": "ē",
    "empty;": "∅",
    "emptyset;": "∅",
    "EmptySmallSquare;": "◻",
    "emptyv;": "∅",
    "EmptyVerySmallSquare;": "▫",
    "emsp13;": " ",
    "emsp14;": " ",
    "emsp;": " ",
    "ENG;": "Ŋ",
    "eng;": "ŋ",
    "ensp;": " ",
    "Eogon;": "Ę",
    "eogon;": "ę",
    "Eopf;": "𝔼",
    "eopf;": "𝕖",
    "epar;": "⋕",
    "eparsl;": "⧣",
    "eplus;": "⩱",
    "epsi;": "ε",
    "Epsilon;": "Ε",
    "epsilon;": "ε",
    "epsiv;": "ϵ",
    "eqcirc;": "≖",
    "eqcolon;": "≕",
    "eqsim;": "≂",
    "eqslantgtr;": "⪖",
    "eqslantless;": "⪕",
    "Equal;": "⩵",
    "equals;": "=",
    "EqualTilde;": "≂",
    "equest;": "≟",
    "Equilibrium;": "⇌",
    "equiv;": "≡",
    "equivDD;": "⩸",
    "eqvparsl;": "⧥",
    "erarr;": "⥱",
    "erDot;": "≓",
    "Escr;": "ℰ",
    "escr;": "ℯ",
    "esdot;": "≐",
    "Esim;": "⩳",
    "esim;": "≂",
    "Eta;": "Η",
    "eta;": "η",
    "ETH": "Ð",
    "eth": "ð",
    "ETH;": "Ð",
    "eth;": "ð",
    "Euml": "Ë",
    "euml": "ë",
    "Euml;": "Ë",
    "euml;": "ë",
    "euro;": "€",
    "excl;": "!",
    "exist;": "∃",
    "Exists;": "∃",
    "expectation;": "ℰ",
    "ExponentialE;": "ⅇ",
    "exponentiale;": "ⅇ",
    "fallingdotseq;": "≒",
    "Fcy;": "Ф",
    "fcy;": "ф",
    "female;": "♀",
    "ffilig;": "ﬃ",
    "fflig;": "ﬀ",
    "ffllig;": "ﬄ",
    "Ffr;": "𝔉",
    "ffr;": "𝔣",
    "filig;": "ﬁ",
    "FilledSmallSquare;": "◼",
    "FilledVerySmallSquare;": "▪",
    "fjlig;": "fj",
    "flat;": "♭",
    "fllig;": "ﬂ",
    "fltns;": "▱",
    "fnof;": "ƒ",
    "Fopf;": "𝔽",
    "fopf;": "𝕗",
    "ForAll;": "∀",
    "forall;": "∀",
    "fork;": "⋔",
    "forkv;": "⫙",
    "Fouriertrf;": "ℱ",
    "fpartint;": "⨍",
    "frac12": "½",
    "frac12;": "½",
    "frac13;": "⅓",
    "frac14": "¼",
    "frac14;": "¼",
    "frac15;": "⅕",
    "frac16;": "⅙",
    "frac18;": "⅛",
    "frac23;": "⅔",
    "frac25;": "⅖",
    "frac34": "¾",
    "frac34;": "¾",
    "frac35;": "⅗",
    "frac38;": "⅜",
    "frac45;": "⅘",
    "frac56;": "⅚",
    "frac58;": "⅝",
    "frac78;": "⅞",
    "frasl;": "⁄",
    "frown;": "⌢",
    "Fscr;": "ℱ",
    "fscr;": "𝒻",
    "gacute;": "ǵ",
    "Gamma;": "Γ",
    "gamma;": "γ",
    "Gammad;": "Ϝ",
    "gammad;": "ϝ",
    "gap;": "⪆",
    "Gbreve;": "Ğ",
    "gbreve;": "ğ",
    "Gcedil;": "Ģ",
    "Gcirc;": "Ĝ",
    "gcirc;": "ĝ",
    "Gcy;": "Г",
    "gcy;": "г",
    "Gdot;": "Ġ",
    "gdot;": "ġ",
    "gE;": "≧",
    "ge;": "≥",
    "gEl;": "⪌",
    "gel;": "⋛",
    "geq;": "≥",
    "geqq;": "≧",
    "geqslant;": "⩾",
    "ges;": "⩾",
    "gescc;": "⪩",
    "gesdot;": "⪀",
    "gesdoto;": "⪂",
    "gesdotol;": "⪄",
    "gesl;": "⋛︀",
    "gesles;": "⪔",
    "Gfr;": "𝔊",
    "gfr;": "𝔤",
    "Gg;": "⋙",
    "gg;": "≫",
    "ggg;": "⋙",
    "gimel;": "ℷ",
    "GJcy;": "Ѓ",
    "gjcy;": "ѓ",
    "gl;": "≷",
    "gla;": "⪥",
    "glE;": "⪒",
    "glj;": "⪤",
    "gnap;": "⪊",
    "gnapprox;": "⪊",
    "gnE;": "≩",
    "gne;": "⪈",
    "gneq;": "⪈",
    "gneqq;": "≩",
    "gnsim;": "⋧",
    "Gopf;": "𝔾",
    "gopf;": "𝕘",
    "grave;": "`",
    "GreaterEqual;": "≥",
    "GreaterEqualLess;": "⋛",
    "GreaterFullEqual;": "≧",
    "GreaterGreater;": "⪢",
    "GreaterLess;": "≷",
    "GreaterSlantEqual;": "⩾",
    "GreaterTilde;": "≳",
    "Gscr;": "𝒢",
    "gscr;": "ℊ",
    "gsim;": "≳",
    "gsime;": "⪎",
    "gsiml;": "⪐",
    "GT": ">",
    "gt": ">",
    "GT;": ">",
    "Gt;": "≫",
    "gt;": ">",
    "gtcc;": "⪧",
    "gtcir;": "⩺",
    "gtdot;": "⋗",
    "gtlPar;": "⦕",
    "gtquest;": "⩼",
    "gtrapprox;": "⪆",
    "gtrarr;": "⥸",
    "gtrdot;": "⋗",
    "gtreqless;": "⋛",
    "gtreqqless;": "⪌",
    "gtrless;": "≷",
    "gtrsim;": "≳",
    "gvertneqq;": "≩︀",
    "gvnE;": "≩︀",
    "Hacek;": "ˇ",
    "hairsp;": " ",
    "half;": "½",
    "hamilt;": "ℋ",
    "HARDcy;": "Ъ",
    "hardcy;": "ъ",
    "hArr;": "⇔",
    "harr;": "↔",
    "harrcir;": "⥈",
    "harrw;": "↭",
    "Hat;": "^",
    "hbar;": "ℏ",
    "Hcirc;": "Ĥ",
    "hcirc;": "ĥ",
    "hearts;": "♥",
    "heartsuit;": "♥",
    "hellip;": "…",
    "hercon;": "⊹",
    "Hfr;": "ℌ",
    "hfr;": "𝔥",
    "HilbertSpace;": "ℋ",
    "hksearow;": "⤥",
    "hkswarow;": "⤦",
    "hoarr;": "⇿",
    "homtht;": "∻",
    "hookleftarrow;": "↩",
    "hookrightarrow;": "↪",
    "Hopf;": "ℍ",
    "hopf;": "𝕙",
    "horbar;": "―",
    "HorizontalLine;": "─",
    "Hscr;": "ℋ",
    "hscr;": "𝒽",
    "hslash;": "ℏ",
    "Hstrok;": "Ħ",
    "hstrok;": "ħ",
    "HumpDownHump;": "≎",
    "HumpEqual;": "≏",
    "hybull;": "⁃",
    "hyphen;": "‐",
    "Iacute": "Í",
    "iacute": "í",
    "Iacute;": "Í",
    "iacute;": "í",
    "ic;": "⁣",
    "Icirc": "Î",
    "icirc": "î",
    "Icirc;": "Î",
    "icirc;": "î",
    "Icy;": "И",
    "icy;": "и",
    "Idot;": "İ",
    "IEcy;": "Е",
    "iecy;": "е",
    "iexcl": "¡",
    "iexcl;": "¡",
    "iff;": "⇔",
    "Ifr;": "ℑ",
    "ifr;": "𝔦",
    "Igrave": "Ì",
    "igrave": "ì",
    "Igrave;": "Ì",
    "igrave;": "ì",
    "ii;": "ⅈ",
    "iiiint;": "⨌",
    "iiint;": "∭",
    "iinfin;": "⧜",
    "iiota;": "℩",
    "IJlig;": "Ĳ",
    "ijlig;": "ĳ",
    "Im;": "ℑ",
    "Imacr;": "Ī",
    "imacr;": "ī",
    "image;": "ℑ",
    "ImaginaryI;": "ⅈ",
    "imagline;": "ℐ",
    "imagpart;": "ℑ",
    "imath;": "ı",
    "imof;": "⊷",
    "imped;": "Ƶ",
    "Implies;": "⇒",
    "in;": "∈",
    "incare;": "℅",
    "infin;": "∞",
    "infintie;": "⧝",
    "inodot;": "ı",
    "Int;": "∬",
    "int;": "∫",
    "intcal;": "⊺",
    "integers;": "ℤ",
    "Integral;": "∫",
    "intercal;": "⊺",
    "Intersection;": "⋂",
    "intlarhk;": "⨗",
    "intprod;": "⨼",
    "InvisibleComma;": "⁣",
    "InvisibleTimes;": "⁢",
    "IOcy;": "Ё",
    "iocy;": "ё",
    "Iogon;": "Į",
    "iogon;": "į",
    "Iopf;": "𝕀",
    "iopf;": "𝕚",
    "Iota;": "Ι",
    "iota;": "ι",
    "iprod;": "⨼",
    "iquest": "¿",
    "iquest;": "¿",
    "Iscr;": "ℐ",
    "iscr;": "𝒾",
    "isin;": "∈",
    "isindot;": "⋵",
    "isinE;": "⋹",
    "isins;": "⋴",
    "isinsv;": "⋳",
    "isinv;": "∈",
    "it;": "⁢",
    "Itilde;": "Ĩ",
    "itilde;": "ĩ",
    "Iukcy;": "І",
    "iukcy;": "і",
    "Iuml": "Ï",
    "iuml": "ï",
    "Iuml;": "Ï",
    "iuml;": "ï",
    "Jcirc;": "Ĵ",
    "jcirc;": "ĵ",
    "Jcy;": "Й",
    "jcy;": "й",
    "Jfr;": "𝔍",
    "jfr;": "𝔧",
    "jmath;": "ȷ",
    "Jopf;": "𝕁",
    "jopf;": "𝕛",
    "Jscr;": "𝒥",
    "jscr;": "𝒿",
    "Jsercy;": "Ј",
    "jsercy;": "ј",
    "Jukcy;": "Є",
    "jukcy;": "є",
    "Kappa;": "Κ",
    "kappa;": "κ",
    "kappav;": "ϰ",
    "Kcedil;": "Ķ",
    "kcedil;": "ķ",
    "Kcy;": "К",
    "kcy;": "к",
    "Kfr;": "𝔎",
    "kfr;": "𝔨",
    "kgreen;": "ĸ",
    "KHcy;": "Х",
    "khcy;": "х",
    "KJcy;": "Ќ",
    "kjcy;": "ќ",
    "Kopf;": "𝕂",
    "kopf;": "𝕜",
    "Kscr;": "𝒦",
    "kscr;": "𝓀",
    "lAarr;": "⇚",
    "Lacute;": "Ĺ",
    "lacute;": "ĺ",
    "laemptyv;": "⦴",
    "lagran;": "ℒ",
    "Lambda;": "Λ",
    "lambda;": "λ",
    "Lang;": "⟪",
    "lang;": "⟨",
    "langd;": "⦑",
    "langle;": "⟨",
    "lap;": "⪅",
    "Laplacetrf;": "ℒ",
    "laquo": "«",
    "laquo;": "«",
    "Larr;": "↞",
    "lArr;": "⇐",
    "larr;": "←",
    "larrb;": "⇤",
    "larrbfs;": "⤟",
    "larrfs;": "⤝",
    "larrhk;": "↩",
    "larrlp;": "↫",
    "larrpl;": "⤹",
    "larrsim;": "⥳",
    "larrtl;": "↢",
    "lat;": "⪫",
    "lAtail;": "⤛",
    "latail;": "⤙",
    "late;": "⪭",
    "lates;": "⪭︀",
    "lBarr;": "⤎",
    "lbarr;": "⤌",
    "lbbrk;": "❲",
    "lbrace;": "{",
    "lbrack;": "[",
    "lbrke;": "⦋",
    "lbrksld;": "⦏",
    "lbrkslu;": "⦍",
    "Lcaron;": "Ľ",
    "lcaron;": "ľ",
    "Lcedil;": "Ļ",
    "lcedil;": "ļ",
    "lceil;": "⌈",
    "lcub;": "{",
    "Lcy;": "Л",
    "lcy;": "л",
    "ldca;": "⤶",
    "ldquo;": "“",
    "ldquor;": "„",
    "ldrdhar;": "⥧",
    "ldrushar;": "⥋",
    "ldsh;": "↲",
    "lE;": "≦",
    "le;": "≤",
    "LeftAngleBracket;": "⟨",
    "LeftArrow;": "←",
    "Leftarrow;": "⇐",
    "leftarrow;": "←",
    "LeftArrowBar;": "⇤",
    "LeftArrowRightArrow;": "⇆",
    "leftarrowtail;": "↢",
    "LeftCeiling;": "⌈",
    "LeftDoubleBracket;": "⟦",
    "LeftDownTeeVector;": "⥡",
    "LeftDownVector;": "⇃",
    "LeftDownVectorBar;": "⥙",
    "LeftFloor;": "⌊",
    "leftharpoondown;": "↽",
    "leftharpoonup;": "↼",
    "leftleftarrows;": "⇇",
    "LeftRightArrow;": "↔",
    "Leftrightarrow;": "⇔",
    "leftrightarrow;": "↔",
    "leftrightarrows;": "⇆",
    "leftrightharpoons;": "⇋",
    "leftrightsquigarrow;": "↭",
    "LeftRightVector;": "⥎",
    "LeftTee;": "⊣",
    "LeftTeeArrow;": "↤",
    "LeftTeeVector;": "⥚",
    "leftthreetimes;": "⋋",
    "LeftTriangle;": "⊲",
    "LeftTriangleBar;": "⧏",
    "LeftTriangleEqual;": "⊴",
    "LeftUpDownVector;": "⥑",
    "LeftUpTeeVector;": "⥠",
    "LeftUpVector;": "↿",
    "LeftUpVectorBar;": "⥘",
    "LeftVector;": "↼",
    "LeftVectorBar;": "⥒",
    "lEg;": "⪋",
    "leg;": "⋚",
    "leq;": "≤",
    "leqq;": "≦",
    "leqslant;": "⩽",
    "les;": "⩽",
    "lescc;": "⪨",
    "lesdot;": "⩿",
    "lesdoto;": "⪁",
    "lesdotor;": "⪃",
    "lesg;": "⋚︀",
    "lesges;": "⪓",
    "lessapprox;": "⪅",
    "lessdot;": "⋖",
    "lesseqgtr;": "⋚",
    "lesseqqgtr;": "⪋",
    "LessEqualGreater;": "⋚",
    "LessFullEqual;": "≦",
    "LessGreater;": "≶",
    "lessgtr;": "≶",
    "LessLess;": "⪡",
    "lesssim;": "≲",
    "LessSlantEqual;": "⩽",
    "LessTilde;": "≲",
    "lfisht;": "⥼",
    "lfloor;": "⌊",
    "Lfr;": "𝔏",
    "lfr;": "𝔩",
    "lg;": "≶",
    "lgE;": "⪑",
    "lHar;": "⥢",
    "lhard;": "↽",
    "lharu;": "↼",
    "lharul;": "⥪",
    "lhblk;": "▄",
    "LJcy;": "Љ",
    "ljcy;": "љ",
    "Ll;": "⋘",
    "ll;": "≪",
    "llarr;": "⇇",
    "llcorner;": "⌞",
    "Lleftarrow;": "⇚",
    "llhard;": "⥫",
    "lltri;": "◺",
    "Lmidot;": "Ŀ",
    "lmidot;": "ŀ",
    "lmoust;": "⎰",
    "lmoustache;": "⎰",
    "lnap;": "⪉",
    "lnapprox;": "⪉",
    "lnE;": "≨",
    "lne;": "⪇",
    "lneq;": "⪇",
    "lneqq;": "≨",
    "lnsim;": "⋦",
    "loang;": "⟬",
    "loarr;": "⇽",
    "lobrk;": "⟦",
    "LongLeftArrow;": "⟵",
    "Longleftarrow;": "⟸",
    "longleftarrow;": "⟵",
    "LongLeftRightArrow;": "⟷",
    "Longleftrightarrow;": "⟺",
    "longleftrightarrow;": "⟷",
    "longmapsto;": "⟼",
    "LongRightArrow;": "⟶",
    "Longrightarrow;": "⟹",
    "longrightarrow;": "⟶",
    "looparrowleft;": "↫",
    "looparrowright;": "↬",
    "lopar;": "⦅",
    "Lopf;": "𝕃",
    "lopf;": "𝕝",
    "loplus;": "⨭",
    "lotimes;": "⨴",
    "lowast;": "∗",
    "lowbar;": "_",
    "LowerLeftArrow;": "↙",
    "LowerRightArrow;": "↘",
    "loz;": "◊",
    "lozenge;": "◊",
    "lozf;": "⧫",
    "lpar;": "(",
    "lparlt;": "⦓",
    "lrarr;": "⇆",
    "lrcorner;": "⌟",
    "lrhar;": "⇋",
    "lrhard;": "⥭",
    "lrm;": "‎",
    "lrtri;": "⊿",
    "lsaquo;": "‹",
    "Lscr;": "ℒ",
    "lscr;": "𝓁",
    "Lsh;": "↰",
    "lsh;": "↰",
    "lsim;": "≲",
    "lsime;": "⪍",
    "lsimg;": "⪏",
    "lsqb;": "[",
    "lsquo;": "‘",
    "lsquor;": "‚",
    "Lstrok;": "Ł",
    "lstrok;": "ł",
    "LT": "<",
    "lt": "<",
    "LT;": "<",
    "Lt;": "≪",
    "lt;": "<",
    "ltcc;": "⪦",
    "ltcir;": "⩹",
    "ltdot;": "⋖",
    "lthree;": "⋋",
    "ltimes;": "⋉",
    "ltlarr;": "⥶",
    "ltquest;": "⩻",
    "ltri;": "◃",
    "ltrie;": "⊴",
    "ltrif;": "◂",
    "ltrPar;": "⦖",
    "lurdshar;": "⥊",
    "luruhar;": "⥦",
    "lvertneqq;": "≨︀",
    "lvnE;": "≨︀",
    "macr": "¯",
    "macr;": "¯",
    "male;": "♂",
    "malt;": "✠",
    "maltese;": "✠",
    "Map;": "⤅",
    "map;": "↦",
    "mapsto;": "↦",
    "mapstodown;": "↧",
    "mapstoleft;": "↤",
    "mapstoup;": "↥",
    "marker;": "▮",
    "mcomma;": "⨩",
    "Mcy;": "М",
    "mcy;": "м",
    "mdash;": "—",
    "mDDot;": "∺",
    "measuredangle;": "∡",
    "MediumSpace;": " ",
    "Mellintrf;": "ℳ",
    "Mfr;": "𝔐",
    "mfr;": "𝔪",
    "mho;": "℧",
    "micro": "µ",
    "micro;": "µ",
    "mid;": "∣",
    "midast;": "*",
    "midcir;": "⫰",
    "middot": "·",
    "middot;": "·",
    "minus;": "−",
    "minusb;": "⊟",
    "minusd;": "∸",
    "minusdu;": "⨪",
    "MinusPlus;": "∓",
    "mlcp;": "⫛",
    "mldr;": "…",
    "mnplus;": "∓",
    "models;": "⊧",
    "Mopf;": "𝕄",
    "mopf;": "𝕞",
    "mp;": "∓",
    "Mscr;": "ℳ",
    "mscr;": "𝓂",
    "mstpos;": "∾",
    "Mu;": "Μ",
    "mu;": "μ",
    "multimap;": "⊸",
    "mumap;": "⊸",
    "nabla;": "∇",
    "Nacute;": "Ń",
    "nacute;": "ń",
    "nang;": "∠⃒",
    "nap;": "≉",
    "napE;": "⩰̸",
    "napid;": "≋̸",
    "napos;": "ŉ",
    "napprox;": "≉",
    "natur;": "♮",
    "natural;": "♮",
    "naturals;": "ℕ",
    "nbsp": " ",
    "nbsp;": " ",
    "nbump;": "≎̸",
    "nbumpe;": "≏̸",
    "ncap;": "⩃",
    "Ncaron;": "Ň",
    "ncaron;": "ň",
    "Ncedil;": "Ņ",
    "ncedil;": "ņ",
    "ncong;": "≇",
    "ncongdot;": "⩭̸",
    "ncup;": "⩂",
    "Ncy;": "Н",
    "ncy;": "н",
    "ndash;": "–",
    "ne;": "≠",
    "nearhk;": "⤤",
    "neArr;": "⇗",
    "nearr;": "↗",
    "nearrow;": "↗",
    "nedot;": "≐̸",
    "NegativeMediumSpace;": "​",
    "NegativeThickSpace;": "​",
    "NegativeThinSpace;": "​",
    "NegativeVeryThinSpace;": "​",
    "nequiv;": "≢",
    "nesear;": "⤨",
    "nesim;": "≂̸",
    "NestedGreaterGreater;": "≫",
    "NestedLessLess;": "≪",
    "NewLine;": "\n",
    "nexist;": "∄",
    "nexists;": "∄",
    "Nfr;": "𝔑",
    "nfr;": "𝔫",
    "ngE;": "≧̸",
    "nge;": "≱",
    "ngeq;": "≱",
    "ngeqq;": "≧̸",
    "ngeqslant;": "⩾̸",
    "nges;": "⩾̸",
    "nGg;": "⋙̸",
    "ngsim;": "≵",
    "nGt;": "≫⃒",
    "ngt;": "≯",
    "ngtr;": "≯",
    "nGtv;": "≫̸",
    "nhArr;": "⇎",
    "nharr;": "↮",
    "nhpar;": "⫲",
    "ni;": "∋",
    "nis;": "⋼",
    "nisd;": "⋺",
    "niv;": "∋",
    "NJcy;": "Њ",
    "njcy;": "њ",
    "nlArr;": "⇍",
    "nlarr;": "↚",
    "nldr;": "‥",
    "nlE;": "≦̸",
    "nle;": "≰",
    "nLeftarrow;": "⇍",
    "nleftarrow;": "↚",
    "nLeftrightarrow;": "⇎",
    "nleftrightarrow;": "↮",
    "nleq;": "≰",
    "nleqq;": "≦̸",
    "nleqslant;": "⩽̸",
    "nles;": "⩽̸",
    "nless;": "≮",
    "nLl;": "⋘̸",
    "nlsim;": "≴",
    "nLt;": "≪⃒",
    "nlt;": "≮",
    "nltri;": "⋪",
    "nltrie;": "⋬",
    "nLtv;": "≪̸",
    "nmid;": "∤",
    "NoBreak;": "⁠",
    "NonBreakingSpace;": " ",
    "Nopf;": "ℕ",
    "nopf;": "𝕟",
    "not": "¬",
    "Not;": "⫬",
    "not;": "¬",
    "NotCongruent;": "≢",
    "NotCupCap;": "≭",
    "NotDoubleVerticalBar;": "∦",
    "NotElement;": "∉",
    "NotEqual;": "≠",
    "NotEqualTilde;": "≂̸",
    "NotExists;": "∄",
    "NotGreater;": "≯",
    "NotGreaterEqual;": "≱",
    "NotGreaterFullEqual;": "≧̸",
    "NotGreaterGreater;": "≫̸",
    "NotGreaterLess;": "≹",
    "NotGreaterSlantEqual;": "⩾̸",
    "NotGreaterTilde;": "≵",
    "NotHumpDownHump;": "≎̸",
    "NotHumpEqual;": "≏̸",
    "notin;": "∉",
    "notindot;": "⋵̸",
    "notinE;": "⋹̸",
    "notinva;": "∉",
    "notinvb;": "⋷",
    "notinvc;": "⋶",
    "NotLeftTriangle;": "⋪",
    "NotLeftTriangleBar;": "⧏̸",
    "NotLeftTriangleEqual;": "⋬",
    "NotLess;": "≮",
    "NotLessEqual;": "≰",
    "NotLessGreater;": "≸",
    "NotLessLess;": "≪̸",
    "NotLessSlantEqual;": "⩽̸",
    "NotLessTilde;": "≴",
    "NotNestedGreaterGreater;": "⪢̸",
    "NotNestedLessLess;": "⪡̸",
    "notni;": "∌",
    "notniva;": "∌",
    "notnivb;": "⋾",
    "notnivc;": "⋽",
    "NotPrecedes;": "⊀",
    "NotPrecedesEqual;": "⪯̸",
    "NotPrecedesSlantEqual;": "⋠",
    "NotReverseElement;": "∌",
    "NotRightTriangle;": "⋫",
    "NotRightTriangleBar;": "⧐̸",
    "NotRightTriangleEqual;": "⋭",
    "NotSquareSubset;": "⊏̸",
    "NotSquareSubsetEqual;": "⋢",
    "NotSquareSuperset;": "⊐̸",
    "NotSquareSupersetEqual;": "⋣",
    "NotSubset;": "⊂⃒",
    "NotSubsetEqual;": "⊈",
    "NotSucceeds;": "⊁",
    "NotSucceedsEqual;": "⪰̸",
    "NotSucceedsSlantEqual;": "⋡",
    "NotSucceedsTilde;": "≿̸",
    "NotSuperset;": "⊃⃒",
    "NotSupersetEqual;": "⊉",
    "NotTilde;": "≁",
    "NotTildeEqual;": "≄",
    "NotTildeFullEqual;": "≇",
    "NotTildeTilde;": "≉",
    "NotVerticalBar;": "∤",
    "npar;": "∦",
    "nparallel;": "∦",
    "nparsl;": "⫽⃥",
    "npart;": "∂̸",
    "npolint;": "⨔",
    "npr;": "⊀",
    "nprcue;": "⋠",
    "npre;": "⪯̸",
    "nprec;": "⊀",
    "npreceq;": "⪯̸",
    "nrArr;": "⇏",
    "nrarr;": "↛",
    "nrarrc;": "⤳̸",
    "nrarrw;": "↝̸",
    "nRightarrow;": "⇏",
    "nrightarrow;": "↛",
    "nrtri;": "⋫",
    "nrtrie;": "⋭",
    "nsc;": "⊁",
    "nsccue;": "⋡",
    "nsce;": "⪰̸",
    "Nscr;": "𝒩",
    "nscr;": "𝓃",
    "nshortmid;": "∤",
    "nshortparallel;": "∦",
    "nsim;": "≁",
    "nsime;": "≄",
    "nsimeq;": "≄",
    "nsmid;": "∤",
    "nspar;": "∦",
    "nsqsube;": "⋢",
    "nsqsupe;": "⋣",
    "nsub;": "⊄",
    "nsubE;": "⫅̸",
    "nsube;": "⊈",
    "nsubset;": "⊂⃒",
    "nsubseteq;": "⊈",
    "nsubseteqq;": "⫅̸",
    "nsucc;": "⊁",
    "nsucceq;": "⪰̸",
    "nsup;": "⊅",
    "nsupE;": "⫆̸",
    "nsupe;": "⊉",
    "nsupset;": "⊃⃒",
    "nsupseteq;": "⊉",
    "nsupseteqq;": "⫆̸",
    "ntgl;": "≹",
    "Ntilde": "Ñ",
    "ntilde": "ñ",
    "Ntilde;": "Ñ",
    "ntilde;": "ñ",
    "ntlg;": "≸",
    "ntriangleleft;": "⋪",
    "ntrianglelefteq;": "⋬",
    "ntriangleright;": "⋫",
    "ntrianglerighteq;": "⋭",
    "Nu;": "Ν",
    "nu;": "ν",
    "num;": "#",
    "numero;": "№",
    "numsp;": " ",
    "nvap;": "≍⃒",
    "nVDash;": "⊯",
    "nVdash;": "⊮",
    "nvDash;": "⊭",
    "nvdash;": "⊬",
    "nvge;": "≥⃒",
    "nvgt;": ">⃒",
    "nvHarr;": "⤄",
    "nvinfin;": "⧞",
    "nvlArr;": "⤂",
    "nvle;": "≤⃒",
    "nvlt;": "<⃒",
    "nvltrie;": "⊴⃒",
    "nvrArr;": "⤃",
    "nvrtrie;": "⊵⃒",
    "nvsim;": "∼⃒",
    "nwarhk;": "⤣",
    "nwArr;": "⇖",
    "nwarr;": "↖",
    "nwarrow;": "↖",
    "nwnear;": "⤧",
    "Oacute": "Ó",
    "oacute": "ó",
    "Oacute;": "Ó",
    "oacute;": "ó",
    "oast;": "⊛",
    "ocir;": "⊚",
    "Ocirc": "Ô",
    "ocirc": "ô",
    "Ocirc;": "Ô",
    "ocirc;": "ô",
    "Ocy;": "О",
    "ocy;": "о",
    "odash;": "⊝",
    "Odblac;": "Ő",
    "odblac;": "ő",
    "odiv;": "⨸",
    "odot;": "⊙",
    "odsold;": "⦼",
    "OElig;": "Œ",
    "oelig;": "œ",
    "ofcir;": "⦿",
    "Ofr;": "𝔒",
    "ofr;": "𝔬",
    "ogon;": "˛",
    "Ograve": "Ò",
    "ograve": "ò",
    "Ograve;": "Ò",
    "ograve;": "ò",
    "ogt;": "⧁",
    "ohbar;": "⦵",
    "ohm;": "Ω",
    "oint;": "∮",
    "olarr;": "↺",
    "olcir;": "⦾",
    "olcross;": "⦻",
    "oline;": "‾",
    "olt;": "⧀",
    "Omacr;": "Ō",
    "omacr;": "ō",
    "Omega;": "Ω",
    "omega;": "ω",
    "Omicron;": "Ο",
    "omicron;": "ο",
    "omid;": "⦶",
    "ominus;": "⊖",
    "Oopf;": "𝕆",
    "oopf;": "𝕠",
    "opar;": "⦷",
    "OpenCurlyDoubleQuote;": "“",
    "OpenCurlyQuote;": "‘",
    "operp;": "⦹",
    "oplus;": "⊕",
    "Or;": "⩔",
    "or;": "∨",
    "orarr;": "↻",
    "ord;": "⩝",
    "order;": "ℴ",
    "orderof;": "ℴ",
    "ordf": "ª",
    "ordf;": "ª",
    "ordm": "º",
    "ordm;": "º",
    "origof;": "⊶",
    "oror;": "⩖",
    "orslope;": "⩗",
    "orv;": "⩛",
    "oS;": "Ⓢ",
    "Oscr;": "𝒪",
    "oscr;": "ℴ",
    "Oslash": "Ø",
    "oslash": "ø",
    "Oslash;": "Ø",
    "oslash;": "ø",
    "osol;": "⊘",
    "Otilde": "Õ",
    "otilde": "õ",
    "Otilde;": "Õ",
    "otilde;": "õ",
    "Otimes;": "⨷",
    "otimes;": "⊗",
    "otimesas;": "⨶",
    "Ouml": "Ö",
    "ouml": "ö",
    "Ouml;": "Ö",
    "ouml;": "ö",
    "ovbar;": "⌽",
    "OverBar;": "‾",
    "OverBrace;": "⏞",
    "OverBracket;": "⎴",
    "OverParenthesis;": "⏜",
    "par;": "∥",
    "para": "¶",
    "para;": "¶",
    "parallel;": "∥",
    "parsim;": "⫳",
    "parsl;": "⫽",
    "part;": "∂",
    "PartialD;": "∂",
    "Pcy;": "П",
    "pcy;": "п",
    "percnt;": "%",
    "period;": ".",
    "permil;": "‰",
    "perp;": "⊥",
    "pertenk;": "‱",
    "Pfr;": "𝔓",
    "pfr;": "𝔭",
    "Phi;": "Φ",
    "phi;": "φ",
    "phiv;": "ϕ",
    "phmmat;": "ℳ",
    "phone;": "☎",
    "Pi;": "Π",
    "pi;": "π",
    "pitchfork;": "⋔",
    "piv;": "ϖ",
    "planck;": "ℏ",
    "planckh;": "ℎ",
    "plankv;": "ℏ",
    "plus;": "+",
    "plusacir;": "⨣",
    "plusb;": "⊞",
    "pluscir;": "⨢",
    "plusdo;": "∔",
    "plusdu;": "⨥",
    "pluse;": "⩲",
    "PlusMinus;": "±",
    "plusmn": "±",
    "plusmn;": "±",
    "plussim;": "⨦",
    "plustwo;": "⨧",
    "pm;": "±",
    "Poincareplane;": "ℌ",
    "pointint;": "⨕",
    "Popf;": "ℙ",
    "popf;": "𝕡",
    "pound": "£",
    "pound;": "£",
    "Pr;": "⪻",
    "pr;": "≺",
    "prap;": "⪷",
    "prcue;": "≼",
    "prE;": "⪳",
    "pre;": "⪯",
    "prec;": "≺",
    "precapprox;": "⪷",
    "preccurlyeq;": "≼",
    "Precedes;": "≺",
    "PrecedesEqual;": "⪯",
    "PrecedesSlantEqual;": "≼",
    "PrecedesTilde;": "≾",
    "preceq;": "⪯",
    "precnapprox;": "⪹",
    "precneqq;": "⪵",
    "precnsim;": "⋨",
    "precsim;": "≾",
    "Prime;": "″",
    "prime;": "′",
    "primes;": "ℙ",
    "prnap;": "⪹",
    "prnE;": "⪵",
    "prnsim;": "⋨",
    "prod;": "∏",
    "Product;": "∏",
    "profalar;": "⌮",
    "profline;": "⌒",
    "profsurf;": "⌓",
    "prop;": "∝",
    "Proportion;": "∷",
    "Proportional;": "∝",
    "propto;": "∝",
    "prsim;": "≾",
    "prurel;": "⊰",
    "Pscr;": "𝒫",
    "pscr;": "𝓅",
    "Psi;": "Ψ",
    "psi;": "ψ",
    "puncsp;": " ",
    "Qfr;": "𝔔",
    "qfr;": "𝔮",
    "qint;": "⨌",
    "Qopf;": "ℚ",
    "qopf;": "𝕢",
    "qprime;": "⁗",
    "Qscr;": "𝒬",
    "qscr;": "𝓆",
    "quaternions;": "ℍ",
    "quatint;": "⨖",
    "quest;": "?",
    "questeq;": "≟",
    "QUOT": "\"",
    "quot": "\"",
    "QUOT;": "\"",
    "quot;": "\"",
    "rAarr;": "⇛",
    "race;": "∽̱",
    "Racute;": "Ŕ",
    "racute;": "ŕ",
    "radic;": "√",
    "raemptyv;": "⦳",
    "Rang;": "⟫",
    "rang;": "⟩",
    "rangd;": "⦒",
    "range;": "⦥",
    "rangle;": "⟩",
    "raquo": "»",
    "raquo;": "»",
    "Rarr;": "↠",
    "rArr;": "⇒",
    "rarr;": "→",
    "rarrap;": "⥵",
    "rarrb;": "⇥",
    "rarrbfs;": "⤠",
    "rarrc;": "⤳",
    "rarrfs;": "⤞",
    "rarrhk;": "↪",
    "rarrlp;": "↬",
    "rarrpl;": "⥅",
    "rarrsim;": "⥴",
    "Rarrtl;": "⤖",
    "rarrtl;": "↣",
    "rarrw;": "↝",
    "rAtail;": "⤜",
    "ratail;": "⤚",
    "ratio;": "∶",
    "rationals;": "ℚ",
    "RBarr;": "⤐",
    "rBarr;": "⤏",
    "rbarr;": "⤍",
    "rbbrk;": "❳",
    "rbrace;": "}",
    "rbrack;": "]",
    "rbrke;": "⦌",
    "rbrksld;": "⦎",
    "rbrkslu;": "⦐",
    "Rcaron;": "Ř",
    "rcaron;": "ř",
    "Rcedil;": "Ŗ",
    "rcedil;": "ŗ",
    "rceil;": "⌉",
    "rcub;": "}",
    "Rcy;": "Р",
    "rcy;": "р",
    "rdca;": "⤷",
    "rdldhar;": "⥩",
    "rdquo;": "”",
    "rdquor;": "”",
    "rdsh;": "↳",
    "Re;": "ℜ",
    "real;": "ℜ",
    "realine;": "ℛ",
    "realpart;": "ℜ",
    "reals;": "ℝ",
    "rect;": "▭",
    "REG": "®",
    "reg": "®",
    "REG;": "®",
    "reg;": "®",
    "ReverseElement;": "∋",
    "ReverseEquilibrium;": "⇋",
    "ReverseUpEquilibrium;": "⥯",
    "rfisht;": "⥽",
    "rfloor;": "⌋",
    "Rfr;": "ℜ",
    "rfr;": "𝔯",
    "rHar;": "⥤",
    "rhard;": "⇁",
    "rharu;": "⇀",
    "rharul;": "⥬",
    "Rho;": "Ρ",
    "rho;": "ρ",
    "rhov;": "ϱ",
    "RightAngleBracket;": "⟩",
    "RightArrow;": "→",
    "Rightarrow;": "⇒",
    "rightarrow;": "→",
    "RightArrowBar;": "⇥",
    "RightArrowLeftArrow;": "⇄",
    "rightarrowtail;": "↣",
    "RightCeiling;": "⌉",
    "RightDoubleBracket;": "⟧",
    "RightDownTeeVector;": "⥝",
    "RightDownVector;": "⇂",
    "RightDownVectorBar;": "⥕",
    "RightFloor;": "⌋",
    "rightharpoondown;": "⇁",
    "rightharpoonup;": "⇀",
    "rightleftarrows;": "⇄",
    "rightleftharpoons;": "⇌",
    "rightrightarrows;": "⇉",
    "rightsquigarrow;": "↝",
    "RightTee;": "⊢",
    "RightTeeArrow;": "↦",
    "RightTeeVector;": "⥛",
    "rightthreetimes;": "⋌",
    "RightTriangle;": "⊳",
    "RightTriangleBar;": "⧐",
    "RightTriangleEqual;": "⊵",
    "RightUpDownVector;": "⥏",
    "RightUpTeeVector;": "⥜",
    "RightUpVector;": "↾",
    "RightUpVectorBar;": "⥔",
    "RightVector;": "⇀",
    "RightVectorBar;": "⥓",
    "ring;": "˚",
    "risingdotseq;": "≓",
    "rlarr;": "⇄",
    "rlhar;": "⇌",
    "rlm;": "‏",
    "rmoust;": "⎱",
    "rmoustache;": "⎱",
    "rnmid;": "⫮",
    "roang;": "⟭",
    "roarr;": "⇾",
    "robrk;": "⟧",
    "ropar;": "⦆",
    "Ropf;": "ℝ",
    "ropf;": "𝕣",
    "roplus;": "⨮",
    "rotimes;": "⨵",
    "RoundImplies;": "⥰",
    "rpar;": ")",
    "rpargt;": "⦔",
    "rppolint;": "⨒",
    "rrarr;": "⇉",
    "Rrightarrow;": "⇛",
    "rsaquo;": "›",
    "Rscr;": "ℛ",
    "rscr;": "𝓇",
    "Rsh;": "↱",
    "rsh;": "↱",
    "rsqb;": "]",
    "rsquo;": "’",
    "rsquor;": "’",
    "rthree;": "⋌",
    "rtimes;": "⋊",
    "rtri;": "▹",
    "rtrie;": "⊵",
    "rtrif;": "▸",
    "rtriltri;": "⧎",
    "RuleDelayed;": "⧴",
    "ruluhar;": "⥨",
    "rx;": "℞",
    "Sacute;": "Ś",
    "sacute;": "ś",
    "sbquo;": "‚",
    "Sc;": "⪼",
    "sc;": "≻",
    "scap;": "⪸",
    "Scaron;": "Š",
    "scaron;": "š",
    "sccue;": "≽",
    "scE;": "⪴",
    "sce;": "⪰",
    "Scedil;": "Ş",
    "scedil;": "ş",
    "Scirc;": "Ŝ",
    "scirc;": "ŝ",
    "scnap;": "⪺",
    "scnE;": "⪶",
    "scnsim;": "⋩",
    "scpolint;": "⨓",
    "scsim;": "≿",
    "Scy;": "С",
    "scy;": "с",
    "sdot;": "⋅",
    "sdotb;": "⊡",
    "sdote;": "⩦",
    "searhk;": "⤥",
    "seArr;": "⇘",
    "searr;": "↘",
    "searrow;": "↘",
    "sect": "§",
    "sect;": "§",
    "semi;": ";",
    "seswar;": "⤩",
    "setminus;": "∖",
    "setmn;": "∖",
    "sext;": "✶",
    "Sfr;": "𝔖",
    "sfr;": "𝔰",
    "sfrown;": "⌢",
    "sharp;": "♯",
    "SHCHcy;": "Щ",
    "shchcy;": "щ",
    "SHcy;": "Ш",
    "shcy;": "ш",
    "ShortDownArrow;": "↓",
    "ShortLeftArrow;": "←",
    "shortmid;": "∣",
    "shortparallel;": "∥",
    "ShortRightArrow;": "→",
    "ShortUpArrow;": "↑",
    "shy": "­",
    "shy;": "­",
    "Sigma;": "Σ",
    "sigma;": "σ",
    "sigmaf;": "ς",
    "sigmav;": "ς",
    "sim;": "∼",
    "simdot;": "⩪",
    "sime;": "≃",
    "simeq;": "≃",
    "simg;": "⪞",
    "simgE;": "⪠",
    "siml;": "⪝",
    "simlE;": "⪟",
    "simne;": "≆",
    "simplus;": "⨤",
    "simrarr;": "⥲",
    "slarr;": "←",
    "SmallCircle;": "∘",
    "smallsetminus;": "∖",
    "smashp;": "⨳",
    "smeparsl;": "⧤",
    "smid;": "∣",
    "smile;": "⌣",
    "smt;": "⪪",
    "smte;": "⪬",
    "smtes;": "⪬︀",
    "SOFTcy;": "Ь",
    "softcy;": "ь",
    "sol;": "/",
    "solb;": "⧄",
    "solbar;": "⌿",
    "Sopf;": "𝕊",
    "sopf;": "𝕤",
    "spades;": "♠",
    "spadesuit;": "♠",
    "spar;": "∥",
    "sqcap;": "⊓",
    "sqcaps;": "⊓︀",
    "sqcup;": "⊔",
    "sqcups;": "⊔︀",
    "Sqrt;": "√",
    "sqsub;": "⊏",
    "sqsube;": "⊑",
    "sqsubset;": "⊏",
    "sqsubseteq;": "⊑",
    "sqsup;": "⊐",
    "sqsupe;": "⊒",
    "sqsupset;": "⊐",
    "sqsupseteq;": "⊒",
    "squ;": "□",
    "Square;": "□",
    "square;": "□",
    "SquareIntersection;": "⊓",
    "SquareSubset;": "⊏",
    "SquareSubsetEqual;": "⊑",
    "SquareSuperset;": "⊐",
    "SquareSupersetEqual;": "⊒",
    "SquareUnion;": "⊔",
    "squarf;": "▪",
    "squf;": "▪",
    "srarr;": "→",
    "Sscr;": "𝒮",
    "sscr;": "𝓈",
    "ssetmn;": "∖",
    "ssmile;": "⌣",
    "sstarf;": "⋆",
    "Star;": "⋆",
    "star;": "☆",
    "starf;": "★",
    "straightepsilon;": "ϵ",
    "straightphi;": "ϕ",
    "strns;": "¯",
    "Sub;": "⋐",
    "sub;": "⊂",
    "subdot;": "⪽",
    "subE;": "⫅",
    "sube;": "⊆",
    "subedot;": "⫃",
    "submult;": "⫁",
    "subnE;": "⫋",
    "subne;": "⊊",
    "subplus;": "⪿",
    "subrarr;": "⥹",
    "Subset;": "⋐",
    "subset;": "⊂",
    "subseteq;": "⊆",
    "subseteqq;": "⫅",
    "SubsetEqual;": "⊆",
    "subsetneq;": "⊊",
    "subsetneqq;": "⫋",
    "subsim;": "⫇",
    "subsub;": "⫕",
    "subsup;": "⫓",
    "succ;": "≻",
    "succapprox;": "⪸",
    "succcurlyeq;": "≽",
    "Succeeds;": "≻",
    "SucceedsEqual;": "⪰",
    "SucceedsSlantEqual;": "≽",
    "SucceedsTilde;": "≿",
    "succeq;": "⪰",
    "succnapprox;": "⪺",
    "succneqq;": "⪶",
    "succnsim;": "⋩",
    "succsim;": "≿",
    "SuchThat;": "∋",
    "Sum;": "∑",
    "sum;": "∑",
    "sung;": "♪",
    "sup1": "¹",
    "sup1;": "¹",
    "sup2": "²",
    "sup2;": "²",
    "sup3": "³",
    "sup3;": "³",
    "Sup;": "⋑",
    "sup;": "⊃",
    "supdot;": "⪾",
    "supdsub;": "⫘",
    "supE;": "⫆",
    "supe;": "⊇",
    "supedot;": "⫄",
    "Superset;": "⊃",
    "SupersetEqual;": "⊇",
    "suphsol;": "⟉",
    "suphsub;": "⫗",
    "suplarr;": "⥻",
    "supmult;": "⫂",
    "supnE;": "⫌",
    "supne;": "⊋",
    "supplus;": "⫀",
    "Supset;": "⋑",
    "supset;": "⊃",
    "supseteq;": "⊇",
    "supseteqq;": "⫆",
    "supsetneq;": "⊋",
    "supsetneqq;": "⫌",
    "supsim;": "⫈",
    "supsub;": "⫔",
    "supsup;": "⫖",
    "swarhk;": "⤦",
    "swArr;": "⇙",
    "swarr;": "↙",
    "swarrow;": "↙",
    "swnwar;": "⤪",
    "szlig": "ß",
    "szlig;": "ß",
    "Tab;": "\t",
    "target;": "⌖",
    "Tau;": "Τ",
    "tau;": "τ",
    "tbrk;": "⎴",
    "Tcaron;": "Ť",
    "tcaron;": "ť",
    "Tcedil;": "Ţ",
    "tcedil;": "ţ",
    "Tcy;": "Т",
    "tcy;": "т",
    "tdot;": "⃛",
    "telrec;": "⌕",
    "Tfr;": "𝔗",
    "tfr;": "𝔱",
    "there4;": "∴",
    "Therefore;": "∴",
    "therefore;": "∴",
    "Theta;": "Θ",
    "theta;": "θ",
    "thetasym;": "ϑ",
    "thetav;": "ϑ",
    "thickapprox;": "≈",
    "thicksim;": "∼",
    "ThickSpace;": "  ",
    "thinsp;": " ",
    "ThinSpace;": " ",
    "thkap;": "≈",
    "thksim;": "∼",
    "THORN": "Þ",
    "thorn": "þ",
    "THORN;": "Þ",
    "thorn;": "þ",
    "Tilde;": "∼",
    "tilde;": "˜",
    "TildeEqual;": "≃",
    "TildeFullEqual;": "≅",
    "TildeTilde;": "≈",
    "times": "×",
    "times;": "×",
    "timesb;": "⊠",
    "timesbar;": "⨱",
    "timesd;": "⨰",
    "tint;": "∭",
    "toea;": "⤨",
    "top;": "⊤",
    "topbot;": "⌶",
    "topcir;": "⫱",
    "Topf;": "𝕋",
    "topf;": "𝕥",
    "topfork;": "⫚",
    "tosa;": "⤩",
    "tprime;": "‴",
    "TRADE;": "™",
    "trade;": "™",
    "triangle;": "▵",
    "triangledown;": "▿",
    "triangleleft;": "◃",
    "trianglelefteq;": "⊴",
    "triangleq;": "≜",
    "triangleright;": "▹",
    "trianglerighteq;": "⊵",
    "tridot;": "◬",
    "trie;": "≜",
    "triminus;": "⨺",
    "TripleDot;": "⃛",
    "triplus;": "⨹",
    "trisb;": "⧍",
    "tritime;": "⨻",
    "trpezium;": "⏢",
    "Tscr;": "𝒯",
    "tscr;": "𝓉",
    "TScy;": "Ц",
    "tscy;": "ц",
    "TSHcy;": "Ћ",
    "tshcy;": "ћ",
    "Tstrok;": "Ŧ",
    "tstrok;": "ŧ",
    "twixt;": "≬",
    "twoheadleftarrow;": "↞",
    "twoheadrightarrow;": "↠",
    "Uacute": "Ú",
    "uacute": "ú",
    "Uacute;": "Ú",
    "uacute;": "ú",
    "Uarr;": "↟",
    "uArr;": "⇑",
    "uarr;": "↑",
    "Uarrocir;": "⥉",
    "Ubrcy;": "Ў",
    "ubrcy;": "ў",
    "Ubreve;": "Ŭ",
    "ubreve;": "ŭ",
    "Ucirc": "Û",
    "ucirc": "û",
    "Ucirc;": "Û",
    "ucirc;": "û",
    "Ucy;": "У",
    "ucy;": "у",
    "udarr;": "⇅",
    "Udblac;": "Ű",
    "udblac;": "ű",
    "udhar;": "⥮",
    "ufisht;": "⥾",
    "Ufr;": "𝔘",
    "ufr;": "𝔲",
    "Ugrave": "Ù",
    "ugrave": "ù",
    "Ugrave;": "Ù",
    "ugrave;": "ù",
    "uHar;": "⥣",
    "uharl;": "↿",
    "uharr;": "↾",
    "uhblk;": "▀",
    "ulcorn;": "⌜",
    "ulcorner;": "⌜",
    "ulcrop;": "⌏",
    "ultri;": "◸",
    "Umacr;": "Ū",
    "umacr;": "ū",
    "uml": "¨",
    "uml;": "¨",
    "UnderBar;": "_",
    "UnderBrace;": "⏟",
    "UnderBracket;": "⎵",
    "UnderParenthesis;": "⏝",
    "Union;": "⋃",
    "UnionPlus;": "⊎",
    "Uogon;": "Ų",
    "uogon;": "ų",
    "Uopf;": "𝕌",
    "uopf;": "𝕦",
    "UpArrow;": "↑",
    "Uparrow;": "⇑",
    "uparrow;": "↑",
    "UpArrowBar;": "⤒",
    "UpArrowDownArrow;": "⇅",
    "UpDownArrow;": "↕",
    "Updownarrow;": "⇕",
    "updownarrow;": "↕",
    "UpEquilibrium;": "⥮",
    "upharpoonleft;": "↿",
    "upharpoonright;": "↾",
    "uplus;": "⊎",
    "UpperLeftArrow;": "↖",
    "UpperRightArrow;": "↗",
    "Upsi;": "ϒ",
    "upsi;": "υ",
    "upsih;": "ϒ",
    "Upsilon;": "Υ",
    "upsilon;": "υ",
    "UpTee;": "⊥",
    "UpTeeArrow;": "↥",
    "upuparrows;": "⇈",
    "urcorn;": "⌝",
    "urcorner;": "⌝",
    "urcrop;": "⌎",
    "Uring;": "Ů",
    "uring;": "ů",
    "urtri;": "◹",
    "Uscr;": "𝒰",
    "uscr;": "𝓊",
    "utdot;": "⋰",
    "Utilde;": "Ũ",
    "utilde;": "ũ",
    "utri;": "▵",
    "utrif;": "▴",
    "uuarr;": "⇈",
    "Uuml": "Ü",
    "uuml": "ü",
    "Uuml;": "Ü",
    "uuml;": "ü",
    "uwangle;": "⦧",
    "vangrt;": "⦜",
    "varepsilon;": "ϵ",
    "varkappa;": "ϰ",
    "varnothing;": "∅",
    "varphi;": "ϕ",
    "varpi;": "ϖ",
    "varpropto;": "∝",
    "vArr;": "⇕",
    "varr;": "↕",
    "varrho;": "ϱ",
    "varsigma;": "ς",
    "varsubsetneq;": "⊊︀",
    "varsubsetneqq;": "⫋︀",
    "varsupsetneq;": "⊋︀",
    "varsupsetneqq;": "⫌︀",
    "vartheta;": "ϑ",
    "vartriangleleft;": "⊲",
    "vartriangleright;": "⊳",
    "Vbar;": "⫫",
    "vBar;": "⫨",
    "vBarv;": "⫩",
    "Vcy;": "В",
    "vcy;": "в",
    "VDash;": "⊫",
    "Vdash;": "⊩",
    "vDash;": "⊨",
    "vdash;": "⊢",
    "Vdashl;": "⫦",
    "Vee;": "⋁",
    "vee;": "∨",
    "veebar;": "⊻",
    "veeeq;": "≚",
    "vellip;": "⋮",
    "Verbar;": "‖",
    "verbar;": "|",
    "Vert;": "‖",
    "vert;": "|",
    "VerticalBar;": "∣",
    "VerticalLine;": "|",
    "VerticalSeparator;": "❘",
    "VerticalTilde;": "≀",
    "VeryThinSpace;": " ",
    "Vfr;": "𝔙",
    "vfr;": "𝔳",
    "vltri;": "⊲",
    "vnsub;": "⊂⃒",
    "vnsup;": "⊃⃒",
    "Vopf;": "𝕍",
    "vopf;": "𝕧",
    "vprop;": "∝",
    "vrtri;": "⊳",
    "Vscr;": "𝒱",
    "vscr;": "𝓋",
    "vsubnE;": "⫋︀",
    "vsubne;": "⊊︀",
    "vsupnE;": "⫌︀",
    "vsupne;": "⊋︀",
    "Vvdash;": "⊪",
    "vzigzag;": "⦚",
    "Wcirc;": "Ŵ",
    "wcirc;": "ŵ",
    "wedbar;": "⩟",
    "Wedge;": "⋀",
    "wedge;": "∧",
    "wedgeq;": "≙",
    "weierp;": "℘",
    "Wfr;": "𝔚",
    "wfr;": "𝔴",
    "Wopf;": "𝕎",
    "wopf;": "𝕨",
    "wp;": "℘",
    "wr;": "≀",
    "wreath;": "≀",
    "Wscr;": "𝒲",
    "wscr;": "𝓌",
    "xcap;": "⋂",
    "xcirc;": "◯",
    "xcup;": "⋃",
    "xdtri;": "▽",
    "Xfr;": "𝔛",
    "xfr;": "𝔵",
    "xhArr;": "⟺",
    "xharr;": "⟷",
    "Xi;": "Ξ",
    "xi;": "ξ",
    "xlArr;": "⟸",
    "xlarr;": "⟵",
    "xmap;": "⟼",
    "xnis;": "⋻",
    "xodot;": "⨀",
    "Xopf;": "𝕏",
    "xopf;": "𝕩",
    "xoplus;": "⨁",
    "xotime;": "⨂",
    "xrArr;": "⟹",
    "xrarr;": "⟶",
    "Xscr;": "𝒳",
    "xscr;": "𝓍",
    "xsqcup;": "⨆",
    "xuplus;": "⨄",
    "xutri;": "△",
    "xvee;": "⋁",
    "xwedge;": "⋀",
    "Yacute": "Ý",
    "yacute": "ý",
    "Yacute;": "Ý",
    "yacute;": "ý",
    "YAcy;": "Я",
    "yacy;": "я",
    "Ycirc;": "Ŷ",
    "ycirc;": "ŷ",
    "Ycy;": "Ы",
    "ycy;": "ы",
    "yen": "¥",
    "yen;": "¥",
    "Yfr;": "𝔜",
    "yfr;": "𝔶",
    "YIcy;": "Ї",
    "yicy;": "ї",
    "Yopf;": "𝕐",
    "yopf;": "𝕪",
    "Yscr;": "𝒴",
    "yscr;": "𝓎",
    "YUcy;": "Ю",
    "yucy;": "ю",
    "yuml": "ÿ",
    "Yuml;": "Ÿ",
    "yuml;": "ÿ",
    "Zacute;": "Ź",
    "zacute;": "ź",
    "Zcaron;": "Ž",
    "zcaron;": "ž",
    "Zcy;": "З",
    "zcy;": "з",
    "Zdot;": "Ż",
    "zdot;": "ż",
    "zeetrf;": "ℨ",
    "ZeroWidthSpace;": "​",
    "Zeta;": "Ζ",
    "zeta;": "ζ",
    "Zfr;": "ℨ",
    "zfr;": "𝔷",
    "ZHcy;": "Ж",
    "zhcy;": "ж",
    "zigrarr;": "⇝",
    "Zopf;": "ℤ",
    "zopf;": "𝕫",
    "Zscr;": "𝒵",
    "zscr;": "𝓏",
    "zwj;": "‍",
    "zwnj;": "‌"
  };

  // 最長實體名長度（不含 & 與分號判斷用）：預先算好供 longest-match。
  var MAX_ENTITY_NAME_LEN = 0;
  (function computeMaxEntityLen() {
    for (var key in ENTITIES) {
      if (Object.prototype.hasOwnProperty.call(ENTITIES, key)) {
        if (key.length > MAX_ENTITY_NAME_LEN) MAX_ENTITY_NAME_LEN = key.length;
      }
    }
  })();

  /* ================================================================
   * 四、跳脫與字元參照解碼/編碼
   * ================================================================ */

  // 文字節點序列化跳脫：&、<、> 與不換行空白（標準序列化規則）。
  function escapeText(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/\u00A0/g, '&nbsp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  // 屬性值序列化跳脫（雙引號包覆）：&、" 與不換行空白。
  function escapeAttr(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/\u00A0/g, '&nbsp;')
      .replace(/"/g, '&quot;');
  }

  // 在 src 的 pos 處（pos 指向 '&' 之後的第一個字元）嘗試消費一個
  // 字元參照。回傳 {value, length}（length 是從 '&' 起算的總長度），
  // 或 null 表示這不是字元參照、'&' 應原樣輸出。
  // inAttribute：屬性值內的歷史規則——無分號的命名參照若緊跟
  // '=' 或英數字，則不解碼（保護 URL query string 如 ?a=1&copy=2）。
  function consumeCharRef(src, pos, inAttribute) {
    var n = src.length;
    if (pos >= n) return null;
    var first = src[pos];

    if (first === '#') {
      // 數字參照：&#123; 或 &#x1F600;
      var i = pos + 1;
      var hex = false;
      if (i < n && (src[i] === 'x' || src[i] === 'X')) {
        hex = true;
        i++;
      }
      var digitStart = i;
      if (hex) {
        while (i < n && isHexDigit(src[i])) i++;
      } else {
        while (i < n && isAsciiDigit(src[i])) i++;
      }
      if (i === digitStart) return null; // "&#" 後無數字：原樣
      var digits = src.slice(digitStart, i);
      var cp = parseInt(digits, hex ? 16 : 10);
      if (i < n && src[i] === ';') i++; // 分號可省略（寬容）
      return { value: normalizeNumericRef(cp), length: i - pos + 1 };
    }

    if (!isAsciiAlnum(first)) return null;

    // 命名參照：longest match。先掃出連續英數字（加可選分號）
    // 界定候選長度，再從最長往下試（避免每次都試 32 種長度）。
    var scan = pos;
    while (scan < n && isAsciiAlnum(src[scan])) scan++;
    if (scan < n && src[scan] === ';') scan++;
    var maxLen = Math.min(MAX_ENTITY_NAME_LEN, scan - pos);
    for (var len = maxLen; len >= 1; len--) {
      var name = src.slice(pos, pos + len);
      if (!Object.prototype.hasOwnProperty.call(ENTITIES, name)) continue;
      var hasSemi = name.charAt(name.length - 1) === ';';
      if (!hasSemi && inAttribute) {
        var next = src[pos + len];
        if (next === '=' || (next !== undefined && isAsciiAlnum(next))) {
          // 屬性內歷史規則：不解碼。繼續找更短的候選也沒意義，
          // 因為更短者同樣會被後續字元擋下或改變語意；直接放棄。
          return null;
        }
      }
      return { value: ENTITIES[name], length: len + 1 };
    }
    return null;
  }

  // 解碼字串中的所有字元參照（文字上下文規則）。
  function decodeEntities(str) {
    str = String(str);
    var amp = str.indexOf('&');
    if (amp === -1) return str;
    var out = '';
    var i = 0;
    var n = str.length;
    while (i < n) {
      var ch = str[i];
      if (ch === '&') {
        var ref = consumeCharRef(str, i + 1, false);
        if (ref) {
          out += ref.value;
          i += ref.length;
          continue;
        }
      }
      out += ch;
      i++;
    }
    return out;
  }

  // 編碼：跳脫 & < > " '，options.nonAscii 為真時把非 ASCII
  // 字元編成十進位數字參照（options.hex 則用十六進位）。
  // options 也可以直接傳 boolean 表示 nonAscii。
  function encodeEntities(str, options) {
    var opts = {};
    if (typeof options === 'boolean') opts.nonAscii = options;
    else if (options) opts = options;
    str = String(str);
    var out = '';
    for (var i = 0; i < str.length; i++) {
      var ch = str[i];
      var code = str.charCodeAt(i);
      if (ch === '&') { out += '&amp;'; continue; }
      if (ch === '<') { out += '&lt;'; continue; }
      if (ch === '>') { out += '&gt;'; continue; }
      if (ch === '"') { out += '&quot;'; continue; }
      if (ch === "'") { out += '&#39;'; continue; }
      if (opts.nonAscii && code > 0x7E) {
        // 處理代理對：合併成單一碼點再編碼。
        var cp = code;
        if (code >= 0xD800 && code <= 0xDBFF && i + 1 < str.length) {
          var lo = str.charCodeAt(i + 1);
          if (lo >= 0xDC00 && lo <= 0xDFFF) {
            cp = 0x10000 + ((code - 0xD800) << 10) + (lo - 0xDC00);
            i++;
          }
        }
        if (opts.hex) out += '&#x' + cp.toString(16).toUpperCase() + ';';
        else out += '&#' + cp + ';';
        continue;
      }
      out += ch;
    }
    return out;
  }

  /* ================================================================
   * 五、Tokenizer
   *
   * 明確狀態機。狀態（state）：
   *   data / rcdata / rawtext / scriptData / plaintext
   *   tagOpen / endTagOpen / tagName
   *   beforeAttrName / attrName / afterAttrName
   *   beforeAttrValue / attrValueDouble / attrValueSingle /
   *   attrValueUnquoted / afterAttrValueQuoted / selfClosingStartTag
   *   bogusComment / markupDeclarationOpen
   *   commentStart / commentStartDash / comment / commentEndDash /
   *   commentEnd / commentEndBang
   *   doctype / beforeDoctypeName / doctypeName / afterDoctypeName /
   *   afterDoctypePublicKeyword / beforeDoctypePublicId /
   *   doctypePublicIdDouble / doctypePublicIdSingle /
   *   afterDoctypePublicId / betweenDoctypePublicSystem /
   *   afterDoctypeSystemKeyword / beforeDoctypeSystemId /
   *   doctypeSystemIdDouble / doctypeSystemIdSingle / afterDoctypeSystemId /
   *   bogusDoctype
   *   cdataSection（在 HTML 內容中視為 bogus comment，僅記錄）
   *
   * Token 形狀：
   *   {type:'doctype', name, publicId, systemId, forceQuirks, line, col}
   *   {type:'startTag'|'endTag', tag, attributes:[{name,value}],
   *    selfClosing, line, col}
   *   {type:'text', data, line, col}
   *   {type:'comment', data, line, col}
   * 連續文字合併成單一 text token。line/col 為 1-based 起始位置。
   * ================================================================ */

  var TOKENIZER_STATES = {
    DATA: 'data',
    RCDATA: 'rcdata',
    RAWTEXT: 'rawtext',
    SCRIPT_DATA: 'scriptData',
    PLAINTEXT: 'plaintext',
    TAG_OPEN: 'tagOpen',
    END_TAG_OPEN: 'endTagOpen',
    TAG_NAME: 'tagName',
    RCDATA_LESS_THAN: 'rcdataLessThan',
    RCDATA_END_TAG_OPEN: 'rcdataEndTagOpen',
    RCDATA_END_TAG_NAME: 'rcdataEndTagName',
    RAWTEXT_LESS_THAN: 'rawtextLessThan',
    RAWTEXT_END_TAG_OPEN: 'rawtextEndTagOpen',
    RAWTEXT_END_TAG_NAME: 'rawtextEndTagName',
    SCRIPT_DATA_LESS_THAN: 'scriptDataLessThan',
    SCRIPT_DATA_ESCAPE_START: 'scriptDataEscapeStart',
    SCRIPT_DATA_ESCAPE_START_DASH: 'scriptDataEscapeStartDash',
    SCRIPT_DATA_ESCAPED: 'scriptDataEscaped',
    SCRIPT_DATA_ESCAPED_DASH: 'scriptDataEscapedDash',
    SCRIPT_DATA_ESCAPED_DASH_DASH: 'scriptDataEscapedDashDash',
    SCRIPT_DATA_ESCAPED_LESS_THAN: 'scriptDataEscapedLessThan',
    SCRIPT_DATA_ESCAPED_END_TAG_OPEN: 'scriptDataEscapedEndTagOpen',
    SCRIPT_DATA_ESCAPED_END_TAG_NAME: 'scriptDataEscapedEndTagName',
    SCRIPT_DATA_DOUBLE_ESCAPE_START: 'scriptDataDoubleEscapeStart',
    SCRIPT_DATA_DOUBLE_ESCAPED: 'scriptDataDoubleEscaped',
    SCRIPT_DATA_DOUBLE_ESCAPED_DASH: 'scriptDataDoubleEscapedDash',
    SCRIPT_DATA_DOUBLE_ESCAPED_DASH_DASH: 'scriptDataDoubleEscapedDashDash',
    SCRIPT_DATA_DOUBLE_ESCAPED_LESS_THAN: 'scriptDataDoubleEscapedLessThan',
    SCRIPT_DATA_DOUBLE_ESCAPE_END: 'scriptDataDoubleEscapeEnd',
    BEFORE_ATTR_NAME: 'beforeAttrName',
    ATTR_NAME: 'attrName',
    AFTER_ATTR_NAME: 'afterAttrName',
    BEFORE_ATTR_VALUE: 'beforeAttrValue',
    ATTR_VALUE_DOUBLE: 'attrValueDouble',
    ATTR_VALUE_SINGLE: 'attrValueSingle',
    ATTR_VALUE_UNQUOTED: 'attrValueUnquoted',
    AFTER_ATTR_VALUE_QUOTED: 'afterAttrValueQuoted',
    SELF_CLOSING: 'selfClosingStartTag',
    BOGUS_COMMENT: 'bogusComment',
    MARKUP_DECLARATION: 'markupDeclarationOpen',
    COMMENT_START: 'commentStart',
    COMMENT_START_DASH: 'commentStartDash',
    COMMENT: 'comment',
    COMMENT_LESS_THAN: 'commentLessThan',
    COMMENT_LESS_THAN_BANG: 'commentLessThanBang',
    COMMENT_LESS_THAN_BANG_DASH: 'commentLessThanBangDash',
    COMMENT_LESS_THAN_BANG_DASH_DASH: 'commentLessThanBangDashDash',
    COMMENT_END_DASH: 'commentEndDash',
    COMMENT_END: 'commentEnd',
    COMMENT_END_BANG: 'commentEndBang',
    DOCTYPE: 'doctype',
    BEFORE_DOCTYPE_NAME: 'beforeDoctypeName',
    DOCTYPE_NAME: 'doctypeName',
    AFTER_DOCTYPE_NAME: 'afterDoctypeName',
    AFTER_DOCTYPE_PUBLIC_KEYWORD: 'afterDoctypePublicKeyword',
    BEFORE_DOCTYPE_PUBLIC_ID: 'beforeDoctypePublicId',
    DOCTYPE_PUBLIC_ID_DOUBLE: 'doctypePublicIdDouble',
    DOCTYPE_PUBLIC_ID_SINGLE: 'doctypePublicIdSingle',
    AFTER_DOCTYPE_PUBLIC_ID: 'afterDoctypePublicId',
    BETWEEN_DOCTYPE_IDS: 'betweenDoctypePublicSystem',
    AFTER_DOCTYPE_SYSTEM_KEYWORD: 'afterDoctypeSystemKeyword',
    BEFORE_DOCTYPE_SYSTEM_ID: 'beforeDoctypeSystemId',
    DOCTYPE_SYSTEM_ID_DOUBLE: 'doctypeSystemIdDouble',
    DOCTYPE_SYSTEM_ID_SINGLE: 'doctypeSystemIdSingle',
    AFTER_DOCTYPE_SYSTEM_ID: 'afterDoctypeSystemId',
    BOGUS_DOCTYPE: 'bogusDoctype',
    CDATA_SECTION: 'cdataSection',
    CDATA_SECTION_BRACKET: 'cdataSectionBracket',
    CDATA_SECTION_END: 'cdataSectionEnd'
  };

  function Tokenizer(src, options) {
    options = options || {};
    // 輸入正規化：CRLF / CR → LF；NUL 在各狀態處理（多數換成 U+FFFD，
    // data 狀態標準是原樣輸出但解析器會忽略——這裡統一換成 U+FFFD
    // 並記錄錯誤，行為可預測）。
    this.src = String(src == null ? '' : src)
      .replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    this.len = this.src.length;
    this.pos = 0;
    this.line = 1;
    this.col = 1;
    this.state = TOKENIZER_STATES.DATA;
    this.returnState = TOKENIZER_STATES.DATA;
    this.tokens = [];
    this.errors = [];
    this.textBuffer = '';
    this.textLine = 1;
    this.textCol = 1;
    this.currentToken = null;      // 正在組裝的 tag/comment/doctype
    this.currentAttr = null;       // 正在組裝的屬性
    this.lastStartTag = null;      // 最近發出的 start tag 名（rawtext 判斷）
    this.tempBuffer = '';          // end tag name 比對用
    this.scriptEscapeDepth = 0;    // script escaped 巢狀深度近似
    // fragment 解析的初始狀態（例如 context 是 title → RCDATA）。
    if (options.initialTag) {
      var t = lower(options.initialTag);
      this.lastStartTag = t;
      if (t === 'script') this.state = TOKENIZER_STATES.SCRIPT_DATA;
      else if (RAW_TEXT_ELEMENTS.has(t)) this.state = TOKENIZER_STATES.RAWTEXT;
      else if (RCDATA_ELEMENTS.has(t)) this.state = TOKENIZER_STATES.RCDATA;
      else if (t === 'plaintext') this.state = TOKENIZER_STATES.PLAINTEXT;
    }
    if (options.allowCdata) this.allowCdata = true;
  }

  Tokenizer.prototype.error = function (message, line, col) {
    this.errors.push({
      message: message,
      line: line == null ? this.line : line,
      col: col == null ? this.col : col
    });
  };

  Tokenizer.prototype.peek = function (offset) {
    var i = this.pos + (offset || 0);
    return i < this.len ? this.src[i] : '';
  };

  Tokenizer.prototype.advance = function (count) {
    count = count == null ? 1 : count;
    for (var i = 0; i < count && this.pos < this.len; i++) {
      if (this.src[this.pos] === '\n') {
        this.line++;
        this.col = 1;
      } else {
        this.col++;
      }
      this.pos++;
    }
  };

  Tokenizer.prototype.emitTextChar = function (ch) {
    if (this.textBuffer === '') {
      this.textLine = this.line;
      this.textCol = this.col;
    }
    this.textBuffer += ch;
  };

  Tokenizer.prototype.emitText = function (str) {
    if (!str) return;
    if (this.textBuffer === '') {
      this.textLine = this.line;
      this.textCol = this.col;
    }
    this.textBuffer += str;
  };

  Tokenizer.prototype.flushText = function () {
    if (this.textBuffer !== '') {
      this.tokens.push({
        type: 'text',
        data: this.textBuffer,
        line: this.textLine,
        col: this.textCol
      });
      this.textBuffer = '';
    }
  };

  Tokenizer.prototype.emitToken = function (token) {
    this.flushText();
    this.tokens.push(token);
  };

  Tokenizer.prototype.newTagToken = function (type) {
    this.currentToken = {
      type: type,
      tag: '',
      attributes: [],
      selfClosing: false,
      line: this.tokenLine,
      col: this.tokenCol
    };
    this.currentAttr = null;
    return this.currentToken;
  };

  Tokenizer.prototype.startAttribute = function () {
    this.finishAttribute();
    this.currentAttr = { name: '', value: '' };
    this.currentToken.attributes.push(this.currentAttr);
  };

  Tokenizer.prototype.finishAttribute = function () {
    if (!this.currentAttr || !this.currentToken) return;
    var attr = this.currentAttr;
    // 重複屬性：保留第一個，後續丟棄並記錄錯誤（標準行為）。
    var attrs = this.currentToken.attributes;
    for (var i = 0; i < attrs.length; i++) {
      if (attrs[i] !== attr && attrs[i].name === attr.name && attr.name !== '') {
        this.error('重複的屬性 "' + attr.name + '"，已忽略後者');
        attrs.splice(attrs.indexOf(attr), 1);
        break;
      }
    }
    this.currentAttr = null;
  };

  // 發出目前 tag token，並依標籤名切換到 rawtext/rcdata/plaintext。
  Tokenizer.prototype.emitCurrentTag = function () {
    this.finishAttribute();
    var token = this.currentToken;
    this.currentToken = null;
    this.currentAttr = null;
    if (token.type === 'endTag' && token.attributes.length > 0) {
      this.error('結束標籤不應帶屬性', token.line, token.col);
      token.attributes = [];
    }
    if (token.type === 'endTag' && token.selfClosing) {
      this.error('結束標籤不應有自閉合斜線', token.line, token.col);
      token.selfClosing = false;
    }
    this.emitToken(token);
    if (token.type === 'startTag') {
      this.lastStartTag = token.tag;
      if (!token.selfClosing || !VOID_ELEMENTS.has(token.tag)) {
        // 注意：<script/> 在 HTML 中斜線被忽略，仍進入 script data。
        if (token.tag === 'script') {
          this.state = TOKENIZER_STATES.SCRIPT_DATA;
          this.scriptEscapeDepth = 0;
          return;
        }
        if (RAW_TEXT_ELEMENTS.has(token.tag)) {
          this.state = TOKENIZER_STATES.RAWTEXT;
          return;
        }
        if (RCDATA_ELEMENTS.has(token.tag)) {
          this.state = TOKENIZER_STATES.RCDATA;
          return;
        }
        if (token.tag === 'plaintext') {
          this.state = TOKENIZER_STATES.PLAINTEXT;
          return;
        }
      }
    }
    this.state = TOKENIZER_STATES.DATA;
  };

  // 判斷 tempBuffer（候選 end tag 名）是否為「適當的結束標籤」：
  // 與最近 start tag 相同（rawtext/rcdata/script 離開條件）。
  Tokenizer.prototype.isAppropriateEndTag = function () {
    return this.tempBuffer !== '' &&
      this.tempBuffer === this.lastStartTag;
  };

  // 在目前位置嘗試消費字元參照（'&' 已確認），成功回傳並前進，
  // 失敗回傳 null 且不前進（呼叫端輸出 '&' 本身）。
  Tokenizer.prototype.consumeCharRefHere = function (inAttribute) {
    var ref = consumeCharRef(this.src, this.pos + 1, inAttribute);
    if (!ref) return null;
    this.advance(ref.length);
    return ref.value;
  };

  // 各狀態的「文字段」停止字元：bulk 掃描整段而非逐字元。
  var RE_STOP_DATA = /[<&\0]/g;
  var RE_STOP_RAWTEXT = /[<\0]/g;
  var RE_STOP_SCRIPT_ESCAPED = /[-<\0]/g;
  var RE_STOP_PLAINTEXT = /\0/g;
  var RE_STOP_ATTR_DOUBLE = /["&\0]/g;
  var RE_STOP_ATTR_SINGLE = /['&\0]/g;
  var RE_STOP_ATTR_UNQUOTED = /[\t\n\f &<>"'`=\0]/g;
  var RE_STOP_COMMENT = /[-<\0]/g;
  var RE_STOP_BOGUS_COMMENT = /[>\0]/g;
  var RE_STOP_TAG_NAME = /[\t\n\f \/>\0]/g;
  var RE_STOP_ATTR_NAME = /[\t\n\f \/>="'<\0]/g;
  var RE_STOP_DOCTYPE_NAME = /[\t\n\f >\0]/g;

  // 從目前位置掃到下一個停止字元（不含），整段前進並回傳該段。
  // 呼叫端保證目前字元不是停止字元，所以回傳非空字串。
  Tokenizer.prototype.scanRun = function (regex) {
    regex.lastIndex = this.pos;
    var match = regex.exec(this.src);
    var end = match ? match.index : this.len;
    var run = this.src.slice(this.pos, end);
    // 更新 line/col：只在段內有換行時才逐一數。
    var nl = run.indexOf('\n');
    if (nl === -1) {
      this.col += run.length;
    } else {
      var count = 0;
      var last = -1;
      for (var i = 0; i < run.length; i++) {
        if (run.charCodeAt(i) === 10) { count++; last = i; }
      }
      this.line += count;
      this.col = run.length - last;
    }
    this.pos = end;
    return run;
  };

  Tokenizer.prototype.emitTextRun = function (regex) {
    if (this.textBuffer === '') {
      this.textLine = this.line;
      this.textCol = this.col;
    }
    this.textBuffer += this.scanRun(regex);
  };

  Tokenizer.prototype.run = function () {
    var S = TOKENIZER_STATES;
    while (this.pos < this.len) {
      var ch = this.src[this.pos];
      switch (this.state) {

        /* ---------- data ---------- */
        case S.DATA:
          if (ch === '&') {
            var refVal = this.consumeCharRefHere(false);
            if (refVal !== null) this.emitText(refVal);
            else { this.emitTextChar('&'); this.advance(); }
          } else if (ch === '<') {
            this.tokenLine = this.line;
            this.tokenCol = this.col;
            this.state = S.TAG_OPEN;
            this.advance();
          } else if (ch === '\0') {
            this.error('文字中出現 NUL 字元，已換成 U+FFFD');
            this.emitTextChar('\uFFFD');
            this.advance();
          } else {
            // 快速路徑：一口氣吃掉一段普通文字。
            if (this.textBuffer === '') {
              this.textLine = this.line;
              this.textCol = this.col;
            }
            this.textBuffer += this.scanRun(RE_STOP_DATA);
          }
          break;

        /* ---------- RCDATA ---------- */
        case S.RCDATA:
          if (ch === '&') {
            var rv = this.consumeCharRefHere(false);
            if (rv !== null) this.emitText(rv);
            else { this.emitTextChar('&'); this.advance(); }
          } else if (ch === '<') {
            this.tokenLine = this.line;
            this.tokenCol = this.col;
            this.state = S.RCDATA_LESS_THAN;
            this.advance();
          } else if (ch === '\0') {
            this.error('RCDATA 中出現 NUL 字元，已換成 U+FFFD');
            this.emitTextChar('\uFFFD');
            this.advance();
          } else {
            this.emitTextRun(RE_STOP_DATA);
          }
          break;

        case S.RCDATA_LESS_THAN:
          if (ch === '/') {
            this.tempBuffer = '';
            this.state = S.RCDATA_END_TAG_OPEN;
            this.advance();
          } else {
            this.emitTextChar('<');
            this.state = S.RCDATA;
            // 不前進，重新處理 ch
          }
          break;

        case S.RCDATA_END_TAG_OPEN:
          if (isAsciiAlpha(ch)) {
            this.newTagToken('endTag');
            this.state = S.RCDATA_END_TAG_NAME;
            // 不前進，由 end-tag-name 狀態消費
          } else {
            this.emitText('</');
            this.state = S.RCDATA;
          }
          break;

        case S.RCDATA_END_TAG_NAME:
          if (isWhitespace(ch) && this.isAppropriateEndTag()) {
            this.currentToken.tag = this.tempBuffer;
            this.state = S.BEFORE_ATTR_NAME;
            this.advance();
          } else if (ch === '/' && this.isAppropriateEndTag()) {
            this.currentToken.tag = this.tempBuffer;
            this.state = S.SELF_CLOSING;
            this.advance();
          } else if (ch === '>' && this.isAppropriateEndTag()) {
            this.currentToken.tag = this.tempBuffer;
            this.advance();
            this.emitCurrentTag();
          } else if (isAsciiAlpha(ch)) {
            this.tempBuffer += lowerAsciiChar(ch);
            this.advance();
          } else {
            this.emitText('</' + this.tempBuffer);
            this.currentToken = null;
            this.state = S.RCDATA;
            // 不前進，重新處理 ch
          }
          break;

        /* ---------- rawtext ---------- */
        case S.RAWTEXT:
          if (ch === '<') {
            this.tokenLine = this.line;
            this.tokenCol = this.col;
            this.state = S.RAWTEXT_LESS_THAN;
            this.advance();
          } else if (ch === '\0') {
            this.error('raw text 中出現 NUL 字元，已換成 U+FFFD');
            this.emitTextChar('\uFFFD');
            this.advance();
          } else {
            this.emitTextRun(RE_STOP_RAWTEXT);
          }
          break;

        case S.RAWTEXT_LESS_THAN:
          if (ch === '/') {
            this.tempBuffer = '';
            this.state = S.RAWTEXT_END_TAG_OPEN;
            this.advance();
          } else {
            this.emitTextChar('<');
            this.state = S.RAWTEXT;
          }
          break;

        case S.RAWTEXT_END_TAG_OPEN:
          if (isAsciiAlpha(ch)) {
            this.newTagToken('endTag');
            this.state = S.RAWTEXT_END_TAG_NAME;
          } else {
            this.emitText('</');
            this.state = S.RAWTEXT;
          }
          break;

        case S.RAWTEXT_END_TAG_NAME:
          if (isWhitespace(ch) && this.isAppropriateEndTag()) {
            this.currentToken.tag = this.tempBuffer;
            this.state = S.BEFORE_ATTR_NAME;
            this.advance();
          } else if (ch === '/' && this.isAppropriateEndTag()) {
            this.currentToken.tag = this.tempBuffer;
            this.state = S.SELF_CLOSING;
            this.advance();
          } else if (ch === '>' && this.isAppropriateEndTag()) {
            this.currentToken.tag = this.tempBuffer;
            this.advance();
            this.emitCurrentTag();
          } else if (isAsciiAlpha(ch)) {
            this.tempBuffer += lowerAsciiChar(ch);
            this.advance();
          } else {
            this.emitText('</' + this.tempBuffer);
            this.currentToken = null;
            this.state = S.RAWTEXT;
          }
          break;

        /* ---------- script data ---------- */
        case S.SCRIPT_DATA:
          if (ch === '<') {
            this.tokenLine = this.line;
            this.tokenCol = this.col;
            this.state = S.SCRIPT_DATA_LESS_THAN;
            this.advance();
          } else if (ch === '\0') {
            this.error('script 中出現 NUL 字元，已換成 U+FFFD');
            this.emitTextChar('\uFFFD');
            this.advance();
          } else {
            this.emitTextRun(RE_STOP_RAWTEXT);
          }
          break;

        case S.SCRIPT_DATA_LESS_THAN:
          if (ch === '/') {
            this.tempBuffer = '';
            this.state = S.SCRIPT_DATA_ESCAPED_END_TAG_OPEN;
            this.advance();
          } else if (ch === '!') {
            this.emitText('<!');
            this.state = S.SCRIPT_DATA_ESCAPE_START;
            this.advance();
          } else {
            this.emitTextChar('<');
            this.state = S.SCRIPT_DATA;
          }
          break;

        case S.SCRIPT_DATA_ESCAPE_START:
          if (ch === '-') {
            this.emitTextChar('-');
            this.state = S.SCRIPT_DATA_ESCAPE_START_DASH;
            this.advance();
          } else {
            this.state = S.SCRIPT_DATA;
          }
          break;

        case S.SCRIPT_DATA_ESCAPE_START_DASH:
          if (ch === '-') {
            this.emitTextChar('-');
            this.state = S.SCRIPT_DATA_ESCAPED_DASH_DASH;
            this.advance();
          } else {
            this.state = S.SCRIPT_DATA;
          }
          break;

        case S.SCRIPT_DATA_ESCAPED:
          if (ch === '-') {
            this.emitTextChar('-');
            this.state = S.SCRIPT_DATA_ESCAPED_DASH;
            this.advance();
          } else if (ch === '<') {
            this.tokenLine = this.line;
            this.tokenCol = this.col;
            this.state = S.SCRIPT_DATA_ESCAPED_LESS_THAN;
            this.advance();
          } else if (ch === '\0') {
            this.emitTextChar('\uFFFD');
            this.advance();
          } else {
            this.emitTextRun(RE_STOP_SCRIPT_ESCAPED);
          }
          break;

        case S.SCRIPT_DATA_ESCAPED_DASH:
          if (ch === '-') {
            this.emitTextChar('-');
            this.state = S.SCRIPT_DATA_ESCAPED_DASH_DASH;
            this.advance();
          } else if (ch === '<') {
            this.tokenLine = this.line;
            this.tokenCol = this.col;
            this.state = S.SCRIPT_DATA_ESCAPED_LESS_THAN;
            this.advance();
          } else if (ch === '\0') {
            this.emitTextChar('\uFFFD');
            this.state = S.SCRIPT_DATA_ESCAPED;
            this.advance();
          } else {
            this.emitTextChar(ch);
            this.state = S.SCRIPT_DATA_ESCAPED;
            this.advance();
          }
          break;

        case S.SCRIPT_DATA_ESCAPED_DASH_DASH:
          if (ch === '-') {
            this.emitTextChar('-');
            this.advance();
          } else if (ch === '<') {
            this.tokenLine = this.line;
            this.tokenCol = this.col;
            this.state = S.SCRIPT_DATA_ESCAPED_LESS_THAN;
            this.advance();
          } else if (ch === '>') {
            this.emitTextChar('>');
            this.state = S.SCRIPT_DATA;
            this.advance();
          } else if (ch === '\0') {
            this.emitTextChar('\uFFFD');
            this.state = S.SCRIPT_DATA_ESCAPED;
            this.advance();
          } else {
            this.emitTextChar(ch);
            this.state = S.SCRIPT_DATA_ESCAPED;
            this.advance();
          }
          break;

        case S.SCRIPT_DATA_ESCAPED_LESS_THAN:
          if (ch === '/') {
            this.tempBuffer = '';
            this.state = S.SCRIPT_DATA_ESCAPED_END_TAG_OPEN;
            this.advance();
          } else if (isAsciiAlpha(ch)) {
            this.emitTextChar('<');
            this.tempBuffer = '';
            this.state = S.SCRIPT_DATA_DOUBLE_ESCAPE_START;
            // 不前進，double-escape-start 消費字母
          } else {
            this.emitTextChar('<');
            this.state = S.SCRIPT_DATA_ESCAPED;
          }
          break;

        case S.SCRIPT_DATA_ESCAPED_END_TAG_OPEN:
          if (isAsciiAlpha(ch)) {
            this.newTagToken('endTag');
            this.state = S.SCRIPT_DATA_ESCAPED_END_TAG_NAME;
          } else {
            this.emitText('</');
            this.state = this.scriptEscapeDepth > 0
              ? S.SCRIPT_DATA_ESCAPED : S.SCRIPT_DATA;
          }
          break;

        case S.SCRIPT_DATA_ESCAPED_END_TAG_NAME:
          if (isWhitespace(ch) && this.isAppropriateEndTag()) {
            this.currentToken.tag = this.tempBuffer;
            this.state = S.BEFORE_ATTR_NAME;
            this.advance();
          } else if (ch === '/' && this.isAppropriateEndTag()) {
            this.currentToken.tag = this.tempBuffer;
            this.state = S.SELF_CLOSING;
            this.advance();
          } else if (ch === '>' && this.isAppropriateEndTag()) {
            this.currentToken.tag = this.tempBuffer;
            this.advance();
            this.emitCurrentTag();
          } else if (isAsciiAlpha(ch)) {
            this.tempBuffer += lowerAsciiChar(ch);
            this.advance();
          } else {
            this.emitText('</' + this.tempBuffer);
            this.currentToken = null;
            this.state = this.scriptEscapeDepth > 0
              ? S.SCRIPT_DATA_ESCAPED : S.SCRIPT_DATA;
          }
          break;

        case S.SCRIPT_DATA_DOUBLE_ESCAPE_START:
          if (isWhitespace(ch) || ch === '/' || ch === '>') {
            this.emitTextChar(ch);
            if (this.tempBuffer === 'script') {
              this.scriptEscapeDepth++;
              this.state = S.SCRIPT_DATA_DOUBLE_ESCAPED;
            } else {
              this.state = S.SCRIPT_DATA_ESCAPED;
            }
            this.advance();
          } else if (isAsciiAlpha(ch)) {
            this.tempBuffer += lowerAsciiChar(ch);
            this.emitTextChar(ch);
            this.advance();
          } else {
            this.state = S.SCRIPT_DATA_ESCAPED;
          }
          break;

        case S.SCRIPT_DATA_DOUBLE_ESCAPED:
          if (ch === '-') {
            this.emitTextChar('-');
            this.state = S.SCRIPT_DATA_DOUBLE_ESCAPED_DASH;
            this.advance();
          } else if (ch === '<') {
            this.emitTextChar('<');
            this.state = S.SCRIPT_DATA_DOUBLE_ESCAPED_LESS_THAN;
            this.advance();
          } else if (ch === '\0') {
            this.emitTextChar('\uFFFD');
            this.advance();
          } else {
            this.emitTextRun(RE_STOP_SCRIPT_ESCAPED);
          }
          break;

        case S.SCRIPT_DATA_DOUBLE_ESCAPED_DASH:
          if (ch === '-') {
            this.emitTextChar('-');
            this.state = S.SCRIPT_DATA_DOUBLE_ESCAPED_DASH_DASH;
            this.advance();
          } else if (ch === '<') {
            this.emitTextChar('<');
            this.state = S.SCRIPT_DATA_DOUBLE_ESCAPED_LESS_THAN;
            this.advance();
          } else if (ch === '\0') {
            this.emitTextChar('\uFFFD');
            this.state = S.SCRIPT_DATA_DOUBLE_ESCAPED;
            this.advance();
          } else {
            this.emitTextChar(ch);
            this.state = S.SCRIPT_DATA_DOUBLE_ESCAPED;
            this.advance();
          }
          break;

        case S.SCRIPT_DATA_DOUBLE_ESCAPED_DASH_DASH:
          if (ch === '-') {
            this.emitTextChar('-');
            this.advance();
          } else if (ch === '<') {
            this.emitTextChar('<');
            this.state = S.SCRIPT_DATA_DOUBLE_ESCAPED_LESS_THAN;
            this.advance();
          } else if (ch === '>') {
            this.emitTextChar('>');
            this.state = S.SCRIPT_DATA;
            this.scriptEscapeDepth = 0;
            this.advance();
          } else if (ch === '\0') {
            this.emitTextChar('\uFFFD');
            this.state = S.SCRIPT_DATA_DOUBLE_ESCAPED;
            this.advance();
          } else {
            this.emitTextChar(ch);
            this.state = S.SCRIPT_DATA_DOUBLE_ESCAPED;
            this.advance();
          }
          break;

        case S.SCRIPT_DATA_DOUBLE_ESCAPED_LESS_THAN:
          if (ch === '/') {
            this.emitTextChar('/');
            this.tempBuffer = '';
            this.state = S.SCRIPT_DATA_DOUBLE_ESCAPE_END;
            this.advance();
          } else {
            this.state = S.SCRIPT_DATA_DOUBLE_ESCAPED;
          }
          break;

        case S.SCRIPT_DATA_DOUBLE_ESCAPE_END:
          if (isWhitespace(ch) || ch === '/' || ch === '>') {
            this.emitTextChar(ch);
            if (this.tempBuffer === 'script') {
              this.scriptEscapeDepth = Math.max(0, this.scriptEscapeDepth - 1);
              this.state = S.SCRIPT_DATA_ESCAPED;
            } else {
              this.state = S.SCRIPT_DATA_DOUBLE_ESCAPED;
            }
            this.advance();
          } else if (isAsciiAlpha(ch)) {
            this.tempBuffer += lowerAsciiChar(ch);
            this.emitTextChar(ch);
            this.advance();
          } else {
            this.state = S.SCRIPT_DATA_DOUBLE_ESCAPED;
          }
          break;

        /* ---------- plaintext ---------- */
        case S.PLAINTEXT:
          if (ch === '\0') {
            this.emitTextChar('\uFFFD');
            this.advance();
          } else {
            if (this.textBuffer === '') {
              this.textLine = this.line;
              this.textCol = this.col;
            }
            this.textBuffer += this.scanRun(RE_STOP_PLAINTEXT);
          }
          break;

        /* ---------- tag open ---------- */
        case S.TAG_OPEN:
          if (ch === '!') {
            this.state = S.MARKUP_DECLARATION;
            this.advance();
          } else if (ch === '/') {
            this.state = S.END_TAG_OPEN;
            this.advance();
          } else if (isAsciiAlpha(ch)) {
            this.newTagToken('startTag');
            this.state = S.TAG_NAME;
            // 不前進，tag name 狀態消費
          } else if (ch === '?') {
            this.error('"<?" 不是合法標籤，視為 bogus comment');
            this.currentToken = {
              type: 'comment', data: '?',
              line: this.tokenLine, col: this.tokenCol
            };
            this.state = S.BOGUS_COMMENT;
            this.advance();
          } else {
            this.error('"<" 後不是標籤開頭，視為文字');
            this.emitTextChar('<');
            this.state = S.DATA;
            // 不前進
          }
          break;

        case S.END_TAG_OPEN:
          if (isAsciiAlpha(ch)) {
            this.newTagToken('endTag');
            this.state = S.TAG_NAME;
          } else if (ch === '>') {
            this.error('"</>" 已丟棄');
            this.state = S.DATA;
            this.advance();
          } else {
            this.error('"</" 後不是標籤名，視為 bogus comment');
            this.currentToken = {
              type: 'comment', data: '',
              line: this.tokenLine, col: this.tokenCol
            };
            this.state = S.BOGUS_COMMENT;
            // 不前進
          }
          break;

        case S.TAG_NAME:
          if (isWhitespace(ch)) {
            this.state = S.BEFORE_ATTR_NAME;
            this.advance();
          } else if (ch === '/') {
            this.state = S.SELF_CLOSING;
            this.advance();
          } else if (ch === '>') {
            this.advance();
            this.emitCurrentTag();
          } else if (ch === '\0') {
            this.error('標籤名中出現 NUL 字元');
            this.currentToken.tag += '\uFFFD';
            this.advance();
          } else {
            this.currentToken.tag +=
              this.scanRun(RE_STOP_TAG_NAME).toLowerCase();
          }
          break;

        /* ---------- attributes ---------- */
        case S.BEFORE_ATTR_NAME:
          if (isWhitespace(ch)) {
            this.advance();
          } else if (ch === '/' || ch === '>') {
            this.state = S.AFTER_ATTR_NAME;
            // 不前進
          } else if (ch === '=') {
            this.error('屬性名以 "=" 開頭');
            this.startAttribute();
            this.currentAttr.name = '=';
            this.state = S.ATTR_NAME;
            this.advance();
          } else {
            this.startAttribute();
            this.state = S.ATTR_NAME;
            // 不前進
          }
          break;

        case S.ATTR_NAME:
          if (isWhitespace(ch) || ch === '/' || ch === '>') {
            this.state = S.AFTER_ATTR_NAME;
            // 不前進
          } else if (ch === '=') {
            this.state = S.BEFORE_ATTR_VALUE;
            this.advance();
          } else if (ch === '"' || ch === "'" || ch === '<') {
            this.error('屬性名中出現非法字元 "' + ch + '"');
            this.currentAttr.name += ch;
            this.advance();
          } else if (ch === '\0') {
            this.currentAttr.name += '\uFFFD';
            this.advance();
          } else {
            this.currentAttr.name +=
              this.scanRun(RE_STOP_ATTR_NAME).toLowerCase();
          }
          break;

        case S.AFTER_ATTR_NAME:
          if (isWhitespace(ch)) {
            this.advance();
          } else if (ch === '/') {
            this.state = S.SELF_CLOSING;
            this.advance();
          } else if (ch === '=') {
            this.state = S.BEFORE_ATTR_VALUE;
            this.advance();
          } else if (ch === '>') {
            this.advance();
            this.emitCurrentTag();
          } else {
            this.startAttribute();
            this.state = S.ATTR_NAME;
            // 不前進
          }
          break;

        case S.BEFORE_ATTR_VALUE:
          if (isWhitespace(ch)) {
            this.advance();
          } else if (ch === '"') {
            this.state = S.ATTR_VALUE_DOUBLE;
            this.advance();
          } else if (ch === "'") {
            this.state = S.ATTR_VALUE_SINGLE;
            this.advance();
          } else if (ch === '>') {
            this.error('屬性缺少值');
            this.advance();
            this.emitCurrentTag();
          } else {
            this.state = S.ATTR_VALUE_UNQUOTED;
            // 不前進
          }
          break;

        case S.ATTR_VALUE_DOUBLE:
          if (ch === '"') {
            this.state = S.AFTER_ATTR_VALUE_QUOTED;
            this.advance();
          } else if (ch === '&') {
            var dv = this.consumeCharRefHere(true);
            if (dv !== null) this.currentAttr.value += dv;
            else { this.currentAttr.value += '&'; this.advance(); }
          } else if (ch === '\0') {
            this.currentAttr.value += '\uFFFD';
            this.advance();
          } else {
            this.currentAttr.value += this.scanRun(RE_STOP_ATTR_DOUBLE);
          }
          break;

        case S.ATTR_VALUE_SINGLE:
          if (ch === "'") {
            this.state = S.AFTER_ATTR_VALUE_QUOTED;
            this.advance();
          } else if (ch === '&') {
            var sv = this.consumeCharRefHere(true);
            if (sv !== null) this.currentAttr.value += sv;
            else { this.currentAttr.value += '&'; this.advance(); }
          } else if (ch === '\0') {
            this.currentAttr.value += '\uFFFD';
            this.advance();
          } else {
            this.currentAttr.value += this.scanRun(RE_STOP_ATTR_SINGLE);
          }
          break;

        case S.ATTR_VALUE_UNQUOTED:
          if (isWhitespace(ch)) {
            this.state = S.BEFORE_ATTR_NAME;
            this.advance();
          } else if (ch === '&') {
            var uv = this.consumeCharRefHere(true);
            if (uv !== null) this.currentAttr.value += uv;
            else { this.currentAttr.value += '&'; this.advance(); }
          } else if (ch === '>') {
            this.advance();
            this.emitCurrentTag();
          } else if (ch === '"' || ch === "'" || ch === '<' ||
                     ch === '=' || ch === '`') {
            this.error('未加引號的屬性值中出現非法字元 "' + ch + '"');
            this.currentAttr.value += ch;
            this.advance();
          } else if (ch === '\0') {
            this.currentAttr.value += '\uFFFD';
            this.advance();
          } else {
            this.currentAttr.value += this.scanRun(RE_STOP_ATTR_UNQUOTED);
          }
          break;

        case S.AFTER_ATTR_VALUE_QUOTED:
          if (isWhitespace(ch)) {
            this.state = S.BEFORE_ATTR_NAME;
            this.advance();
          } else if (ch === '/') {
            this.state = S.SELF_CLOSING;
            this.advance();
          } else if (ch === '>') {
            this.advance();
            this.emitCurrentTag();
          } else {
            this.error('屬性值後缺少空白分隔');
            this.state = S.BEFORE_ATTR_NAME;
            // 不前進
          }
          break;

        case S.SELF_CLOSING:
          if (ch === '>') {
            this.currentToken.selfClosing = true;
            this.advance();
            this.emitCurrentTag();
          } else {
            this.error('"/" 後不是 ">"，忽略斜線');
            this.state = S.BEFORE_ATTR_NAME;
            // 不前進
          }
          break;

        /* ---------- markup declaration / comments / doctype ---------- */
        case S.MARKUP_DECLARATION:
          if (this.src.slice(this.pos, this.pos + 2) === '--') {
            this.currentToken = {
              type: 'comment', data: '',
              line: this.tokenLine, col: this.tokenCol
            };
            this.advance(2);
            this.state = S.COMMENT_START;
          } else if (lower(this.src.slice(this.pos, this.pos + 7)) === 'doctype') {
            this.advance(7);
            this.state = S.DOCTYPE;
          } else if (this.src.slice(this.pos, this.pos + 7) === '[CDATA[') {
            if (this.allowCdata) {
              this.advance(7);
              this.state = S.CDATA_SECTION;
            } else {
              this.error('HTML 內容中的 CDATA 視為 bogus comment');
              this.currentToken = {
                type: 'comment', data: '[CDATA[',
                line: this.tokenLine, col: this.tokenCol
              };
              this.advance(7);
              this.state = S.BOGUS_COMMENT;
            }
          } else {
            this.error('不正確的 markup declaration，視為 bogus comment');
            this.currentToken = {
              type: 'comment', data: '',
              line: this.tokenLine, col: this.tokenCol
            };
            this.state = S.BOGUS_COMMENT;
            // 不前進
          }
          break;

        case S.BOGUS_COMMENT:
          if (ch === '>') {
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else if (ch === '\0') {
            this.currentToken.data += '\uFFFD';
            this.advance();
          } else {
            this.currentToken.data += this.scanRun(RE_STOP_BOGUS_COMMENT);
          }
          break;

        case S.COMMENT_START:
          if (ch === '-') {
            this.state = S.COMMENT_START_DASH;
            this.advance();
          } else if (ch === '>') {
            this.error('註解突然結束 "<!-->"');
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else {
            this.state = S.COMMENT;
            // 不前進
          }
          break;

        case S.COMMENT_START_DASH:
          if (ch === '-') {
            this.state = S.COMMENT_END;
            this.advance();
          } else if (ch === '>') {
            this.error('註解突然結束 "<!--->"');
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else {
            this.currentToken.data += '-';
            this.state = S.COMMENT;
            // 不前進
          }
          break;

        case S.COMMENT:
          if (ch === '<') {
            this.currentToken.data += '<';
            this.state = S.COMMENT_LESS_THAN;
            this.advance();
          } else if (ch === '-') {
            this.state = S.COMMENT_END_DASH;
            this.advance();
          } else if (ch === '\0') {
            this.currentToken.data += '\uFFFD';
            this.advance();
          } else {
            this.currentToken.data += this.scanRun(RE_STOP_COMMENT);
          }
          break;

        case S.COMMENT_LESS_THAN:
          if (ch === '!') {
            this.currentToken.data += '!';
            this.state = S.COMMENT_LESS_THAN_BANG;
            this.advance();
          } else if (ch === '<') {
            this.currentToken.data += '<';
            this.advance();
          } else {
            this.state = S.COMMENT;
          }
          break;

        case S.COMMENT_LESS_THAN_BANG:
          if (ch === '-') {
            this.state = S.COMMENT_LESS_THAN_BANG_DASH;
            this.advance();
          } else {
            this.state = S.COMMENT;
          }
          break;

        case S.COMMENT_LESS_THAN_BANG_DASH:
          if (ch === '-') {
            this.state = S.COMMENT_LESS_THAN_BANG_DASH_DASH;
            this.advance();
          } else {
            this.state = S.COMMENT_END_DASH;
          }
          break;

        case S.COMMENT_LESS_THAN_BANG_DASH_DASH:
          if (ch === '>' || this.pos >= this.len) {
            this.error('註解內巢狀 "<!--"');
            this.state = S.COMMENT_END;
            // 不前進
          } else {
            this.error('註解內巢狀 "<!--"');
            this.state = S.COMMENT_END;
          }
          break;

        case S.COMMENT_END_DASH:
          if (ch === '-') {
            this.state = S.COMMENT_END;
            this.advance();
          } else {
            this.currentToken.data += '-';
            this.state = S.COMMENT;
            // 不前進
          }
          break;

        case S.COMMENT_END:
          if (ch === '>') {
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else if (ch === '!') {
            this.state = S.COMMENT_END_BANG;
            this.advance();
          } else if (ch === '-') {
            this.currentToken.data += '-';
            this.advance();
          } else {
            this.currentToken.data += '--';
            this.state = S.COMMENT;
            // 不前進
          }
          break;

        case S.COMMENT_END_BANG:
          if (ch === '-') {
            this.currentToken.data += '--!';
            this.state = S.COMMENT_END_DASH;
            this.advance();
          } else if (ch === '>') {
            this.error('註解以 "--!>" 結束');
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else {
            this.currentToken.data += '--!';
            this.state = S.COMMENT;
            // 不前進
          }
          break;

        /* ---------- doctype ---------- */
        case S.DOCTYPE:
          if (isWhitespace(ch)) {
            this.state = S.BEFORE_DOCTYPE_NAME;
            this.advance();
          } else if (ch === '>') {
            this.state = S.BEFORE_DOCTYPE_NAME;
            // 不前進，由 before-name 處理缺名
          } else {
            this.error('DOCTYPE 後缺少空白');
            this.state = S.BEFORE_DOCTYPE_NAME;
          }
          break;

        case S.BEFORE_DOCTYPE_NAME:
          if (isWhitespace(ch)) {
            this.advance();
          } else if (ch === '>') {
            this.error('DOCTYPE 缺少名稱');
            this.currentToken = {
              type: 'doctype', name: '', publicId: null, systemId: null,
              forceQuirks: true, line: this.tokenLine, col: this.tokenCol
            };
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else {
            this.currentToken = {
              type: 'doctype', name: '', publicId: null, systemId: null,
              forceQuirks: false, line: this.tokenLine, col: this.tokenCol
            };
            this.state = S.DOCTYPE_NAME;
            // 不前進
          }
          break;

        case S.DOCTYPE_NAME:
          if (isWhitespace(ch)) {
            this.state = S.AFTER_DOCTYPE_NAME;
            this.advance();
          } else if (ch === '>') {
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else if (ch === '\0') {
            this.currentToken.name += '\uFFFD';
            this.advance();
          } else {
            this.currentToken.name +=
              this.scanRun(RE_STOP_DOCTYPE_NAME).toLowerCase();
          }
          break;

        case S.AFTER_DOCTYPE_NAME:
          if (isWhitespace(ch)) {
            this.advance();
          } else if (ch === '>') {
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else if (lower(this.src.slice(this.pos, this.pos + 6)) === 'public') {
            this.advance(6);
            this.state = S.AFTER_DOCTYPE_PUBLIC_KEYWORD;
          } else if (lower(this.src.slice(this.pos, this.pos + 6)) === 'system') {
            this.advance(6);
            this.state = S.AFTER_DOCTYPE_SYSTEM_KEYWORD;
          } else {
            this.error('DOCTYPE 名稱後出現無法辨識內容');
            this.currentToken.forceQuirks = true;
            this.state = S.BOGUS_DOCTYPE;
            // 不前進
          }
          break;

        case S.AFTER_DOCTYPE_PUBLIC_KEYWORD:
          if (isWhitespace(ch)) {
            this.state = S.BEFORE_DOCTYPE_PUBLIC_ID;
            this.advance();
          } else if (ch === '"' || ch === "'") {
            this.error('DOCTYPE PUBLIC 後缺少空白');
            this.currentToken.publicId = '';
            this.state = ch === '"'
              ? S.DOCTYPE_PUBLIC_ID_DOUBLE : S.DOCTYPE_PUBLIC_ID_SINGLE;
            this.advance();
          } else if (ch === '>') {
            this.error('DOCTYPE PUBLIC 缺少識別字');
            this.currentToken.forceQuirks = true;
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else {
            this.error('DOCTYPE PUBLIC 後內容不正確');
            this.currentToken.forceQuirks = true;
            this.state = S.BOGUS_DOCTYPE;
          }
          break;

        case S.BEFORE_DOCTYPE_PUBLIC_ID:
          if (isWhitespace(ch)) {
            this.advance();
          } else if (ch === '"' || ch === "'") {
            this.currentToken.publicId = '';
            this.state = ch === '"'
              ? S.DOCTYPE_PUBLIC_ID_DOUBLE : S.DOCTYPE_PUBLIC_ID_SINGLE;
            this.advance();
          } else if (ch === '>') {
            this.error('DOCTYPE PUBLIC 缺少識別字');
            this.currentToken.forceQuirks = true;
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else {
            this.error('DOCTYPE PUBLIC 識別字缺少引號');
            this.currentToken.forceQuirks = true;
            this.state = S.BOGUS_DOCTYPE;
          }
          break;

        case S.DOCTYPE_PUBLIC_ID_DOUBLE:
          if (ch === '"') {
            this.state = S.AFTER_DOCTYPE_PUBLIC_ID;
            this.advance();
          } else if (ch === '>') {
            this.error('DOCTYPE PUBLIC 識別字未關閉');
            this.currentToken.forceQuirks = true;
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else {
            this.currentToken.publicId += ch === '\0' ? '\uFFFD' : ch;
            this.advance();
          }
          break;

        case S.DOCTYPE_PUBLIC_ID_SINGLE:
          if (ch === "'") {
            this.state = S.AFTER_DOCTYPE_PUBLIC_ID;
            this.advance();
          } else if (ch === '>') {
            this.error('DOCTYPE PUBLIC 識別字未關閉');
            this.currentToken.forceQuirks = true;
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else {
            this.currentToken.publicId += ch === '\0' ? '\uFFFD' : ch;
            this.advance();
          }
          break;

        case S.AFTER_DOCTYPE_PUBLIC_ID:
          if (isWhitespace(ch)) {
            this.state = S.BETWEEN_DOCTYPE_IDS;
            this.advance();
          } else if (ch === '>') {
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else if (ch === '"' || ch === "'") {
            this.error('DOCTYPE 兩個識別字間缺少空白');
            this.currentToken.systemId = '';
            this.state = ch === '"'
              ? S.DOCTYPE_SYSTEM_ID_DOUBLE : S.DOCTYPE_SYSTEM_ID_SINGLE;
            this.advance();
          } else {
            this.error('DOCTYPE PUBLIC 識別字後內容不正確');
            this.currentToken.forceQuirks = true;
            this.state = S.BOGUS_DOCTYPE;
          }
          break;

        case S.BETWEEN_DOCTYPE_IDS:
          if (isWhitespace(ch)) {
            this.advance();
          } else if (ch === '>') {
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else if (ch === '"' || ch === "'") {
            this.currentToken.systemId = '';
            this.state = ch === '"'
              ? S.DOCTYPE_SYSTEM_ID_DOUBLE : S.DOCTYPE_SYSTEM_ID_SINGLE;
            this.advance();
          } else {
            this.error('DOCTYPE SYSTEM 識別字缺少引號');
            this.currentToken.forceQuirks = true;
            this.state = S.BOGUS_DOCTYPE;
          }
          break;

        case S.AFTER_DOCTYPE_SYSTEM_KEYWORD:
          if (isWhitespace(ch)) {
            this.state = S.BEFORE_DOCTYPE_SYSTEM_ID;
            this.advance();
          } else if (ch === '"' || ch === "'") {
            this.error('DOCTYPE SYSTEM 後缺少空白');
            this.currentToken.systemId = '';
            this.state = ch === '"'
              ? S.DOCTYPE_SYSTEM_ID_DOUBLE : S.DOCTYPE_SYSTEM_ID_SINGLE;
            this.advance();
          } else if (ch === '>') {
            this.error('DOCTYPE SYSTEM 缺少識別字');
            this.currentToken.forceQuirks = true;
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else {
            this.error('DOCTYPE SYSTEM 後內容不正確');
            this.currentToken.forceQuirks = true;
            this.state = S.BOGUS_DOCTYPE;
          }
          break;

        case S.BEFORE_DOCTYPE_SYSTEM_ID:
          if (isWhitespace(ch)) {
            this.advance();
          } else if (ch === '"' || ch === "'") {
            this.currentToken.systemId = '';
            this.state = ch === '"'
              ? S.DOCTYPE_SYSTEM_ID_DOUBLE : S.DOCTYPE_SYSTEM_ID_SINGLE;
            this.advance();
          } else if (ch === '>') {
            this.error('DOCTYPE SYSTEM 缺少識別字');
            this.currentToken.forceQuirks = true;
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else {
            this.error('DOCTYPE SYSTEM 識別字缺少引號');
            this.currentToken.forceQuirks = true;
            this.state = S.BOGUS_DOCTYPE;
          }
          break;

        case S.DOCTYPE_SYSTEM_ID_DOUBLE:
          if (ch === '"') {
            this.state = S.AFTER_DOCTYPE_SYSTEM_ID;
            this.advance();
          } else if (ch === '>') {
            this.error('DOCTYPE SYSTEM 識別字未關閉');
            this.currentToken.forceQuirks = true;
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else {
            this.currentToken.systemId += ch === '\0' ? '\uFFFD' : ch;
            this.advance();
          }
          break;

        case S.DOCTYPE_SYSTEM_ID_SINGLE:
          if (ch === "'") {
            this.state = S.AFTER_DOCTYPE_SYSTEM_ID;
            this.advance();
          } else if (ch === '>') {
            this.error('DOCTYPE SYSTEM 識別字未關閉');
            this.currentToken.forceQuirks = true;
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else {
            this.currentToken.systemId += ch === '\0' ? '\uFFFD' : ch;
            this.advance();
          }
          break;

        case S.AFTER_DOCTYPE_SYSTEM_ID:
          if (isWhitespace(ch)) {
            this.advance();
          } else if (ch === '>') {
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else {
            this.error('DOCTYPE SYSTEM 識別字後出現多餘內容');
            this.state = S.BOGUS_DOCTYPE;
            // 不前進
          }
          break;

        case S.BOGUS_DOCTYPE:
          if (ch === '>') {
            this.advance();
            this.emitToken(this.currentToken);
            this.currentToken = null;
            this.state = S.DATA;
          } else {
            this.advance();
          }
          break;

        /* ---------- CDATA（僅 allowCdata 時） ---------- */
        case S.CDATA_SECTION:
          if (ch === ']') {
            this.state = S.CDATA_SECTION_BRACKET;
            this.advance();
          } else {
            this.emitTextChar(ch);
            this.advance();
          }
          break;

        case S.CDATA_SECTION_BRACKET:
          if (ch === ']') {
            this.state = S.CDATA_SECTION_END;
            this.advance();
          } else {
            this.emitTextChar(']');
            this.state = S.CDATA_SECTION;
          }
          break;

        case S.CDATA_SECTION_END:
          if (ch === '>') {
            this.state = S.DATA;
            this.advance();
          } else if (ch === ']') {
            this.emitTextChar(']');
            this.advance();
          } else {
            this.emitText(']]');
            this.state = S.CDATA_SECTION;
          }
          break;

        default:
          this.error('tokenizer 進入未知狀態：' + this.state);
          this.state = S.DATA;
          break;
      }
    }
    this.finishAtEof();
    this.flushText();
    return { tokens: this.tokens, errors: this.errors };
  };

  // EOF 處理：依目前狀態收尾（未關閉的標籤丟棄、註解/doctype 發出等）。
  Tokenizer.prototype.finishAtEof = function () {
    var S = TOKENIZER_STATES;
    switch (this.state) {
      case S.DATA:
      case S.PLAINTEXT:
        break;
      case S.RCDATA:
      case S.RAWTEXT:
      case S.SCRIPT_DATA:
      case S.SCRIPT_DATA_ESCAPED:
      case S.SCRIPT_DATA_DOUBLE_ESCAPED:
        this.error('檔案結束時元素未關閉（' + (this.lastStartTag || '?') + '）');
        break;
      case S.RCDATA_LESS_THAN:
      case S.RAWTEXT_LESS_THAN:
      case S.SCRIPT_DATA_LESS_THAN:
        this.emitTextChar('<');
        this.error('檔案結束時元素未關閉');
        break;
      case S.RCDATA_END_TAG_OPEN:
      case S.RAWTEXT_END_TAG_OPEN:
      case S.SCRIPT_DATA_ESCAPED_END_TAG_OPEN:
        this.emitText('</');
        this.error('檔案結束時元素未關閉');
        break;
      case S.RCDATA_END_TAG_NAME:
      case S.RAWTEXT_END_TAG_NAME:
      case S.SCRIPT_DATA_ESCAPED_END_TAG_NAME:
        this.emitText('</' + this.tempBuffer);
        this.currentToken = null;
        this.error('檔案結束時元素未關閉');
        break;
      case S.TAG_OPEN:
        this.error('檔案以 "<" 結束');
        this.emitTextChar('<');
        break;
      case S.END_TAG_OPEN:
        this.error('檔案以 "</" 結束');
        this.emitText('</');
        break;
      case S.BOGUS_COMMENT:
      case S.COMMENT_START:
      case S.COMMENT_START_DASH:
      case S.COMMENT:
      case S.COMMENT_LESS_THAN:
      case S.COMMENT_LESS_THAN_BANG:
      case S.COMMENT_LESS_THAN_BANG_DASH:
      case S.COMMENT_LESS_THAN_BANG_DASH_DASH:
      case S.COMMENT_END_DASH:
      case S.COMMENT_END:
      case S.COMMENT_END_BANG:
        this.error('註解未關閉');
        if (this.currentToken) {
          this.emitToken(this.currentToken);
          this.currentToken = null;
        }
        break;
      case S.DOCTYPE:
      case S.BEFORE_DOCTYPE_NAME:
      case S.DOCTYPE_NAME:
      case S.AFTER_DOCTYPE_NAME:
      case S.AFTER_DOCTYPE_PUBLIC_KEYWORD:
      case S.BEFORE_DOCTYPE_PUBLIC_ID:
      case S.DOCTYPE_PUBLIC_ID_DOUBLE:
      case S.DOCTYPE_PUBLIC_ID_SINGLE:
      case S.AFTER_DOCTYPE_PUBLIC_ID:
      case S.BETWEEN_DOCTYPE_IDS:
      case S.AFTER_DOCTYPE_SYSTEM_KEYWORD:
      case S.BEFORE_DOCTYPE_SYSTEM_ID:
      case S.DOCTYPE_SYSTEM_ID_DOUBLE:
      case S.DOCTYPE_SYSTEM_ID_SINGLE:
      case S.AFTER_DOCTYPE_SYSTEM_ID:
      case S.BOGUS_DOCTYPE:
        this.error('DOCTYPE 未完成');
        if (!this.currentToken) {
          this.currentToken = {
            type: 'doctype', name: '', publicId: null, systemId: null,
            forceQuirks: true, line: this.tokenLine, col: this.tokenCol
          };
        }
        this.currentToken.forceQuirks = true;
        this.emitToken(this.currentToken);
        this.currentToken = null;
        break;
      case S.CDATA_SECTION:
      case S.CDATA_SECTION_BRACKET:
      case S.CDATA_SECTION_END:
        this.error('CDATA 區段未關閉');
        break;
      default:
        // tag name / 屬性等狀態：未完成的標籤整體丟棄（標準行為）。
        this.error('檔案結束時標籤未完成，已丟棄');
        this.currentToken = null;
        this.currentAttr = null;
        break;
    }
    this.state = S.DATA;
  };

  function tokenizeInternal(src, options) {
    var tz = new Tokenizer(src, options);
    return tz.run();
  }
  function tokenize(src) {
    return tokenizeInternal(src).tokens;
  }
  function tokenizeWithErrors(src) {
    return tokenizeInternal(src);
  }

  /* ================================================================
   * 六、DOM 介面層
   *
   * 優先使用 B.dom（browser-dom.js）。契約：
   *   B.dom.createElement(tag, doc) / createTextNode(data, doc) /
   *   createComment(data, doc) / createDocumentFragment(doc) /
   *   createDocument() → nodeType 9，含 documentElement/head/body/title
   *   節點具 nodeType、tagName（大寫）、localName、attributes
   *   [{name,value}]、childNodes、parentNode、get/setAttribute、
   *   appendChild 等。
   * 若執行期 B.dom 不存在或不完整，退回下方最小實作，形狀相同。
   * 本層所有存取都做防禦：方法缺失時直接操作 childNodes/attributes。
   * ================================================================ */

  // Fallback 節點共用 prototype（避免每節點 defineProperty 的成本）。
  var FallbackNodeProto = {};
  FallbackNodeProto.appendChild = function (child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  };
  FallbackNodeProto.insertBefore = function (child, ref) {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    var idx = this.childNodes.indexOf(ref);
    if (idx === -1) this.childNodes.push(child);
    else this.childNodes.splice(idx, 0, child);
    child.parentNode = this;
    return child;
  };
  FallbackNodeProto.removeChild = function (child) {
    var idx = this.childNodes.indexOf(child);
    if (idx !== -1) this.childNodes.splice(idx, 1);
    if (child.parentNode === this) child.parentNode = null;
    return child;
  };
  FallbackNodeProto.replaceChild = function (next, old) {
    this.insertBefore(next, old);
    this.removeChild(old);
    return old;
  };
  FallbackNodeProto.hasChildNodes = function () {
    return this.childNodes.length > 0;
  };
  Object.defineProperties(FallbackNodeProto, {
    firstChild: {
      get: function () { return this.childNodes[0] || null; }
    },
    lastChild: {
      get: function () {
        return this.childNodes[this.childNodes.length - 1] || null;
      }
    },
    nextSibling: {
      get: function () {
        if (!this.parentNode) return null;
        var sibs = this.parentNode.childNodes;
        var i = sibs.indexOf(this);
        return i !== -1 && i + 1 < sibs.length ? sibs[i + 1] : null;
      }
    },
    previousSibling: {
      get: function () {
        if (!this.parentNode) return null;
        var sibs = this.parentNode.childNodes;
        var i = sibs.indexOf(this);
        return i > 0 ? sibs[i - 1] : null;
      }
    },
    textContent: {
      get: function () { return textContentOf(this); },
      set: function (value) {
        while (this.childNodes.length) {
          this.removeChild(this.childNodes[0]);
        }
        if (value !== '' && value != null) {
          this.appendChild(fallbackTextNode(String(value),
            this.nodeType === 9 ? this : this.ownerDocument));
        }
      }
    }
  });

  var FallbackElementProto = Object.create(FallbackNodeProto);
  FallbackElementProto.getAttribute = function (name) {
    name = lower(name);
    for (var i = 0; i < this.attributes.length; i++) {
      if (this.attributes[i].name === name) return this.attributes[i].value;
    }
    return null;
  };
  FallbackElementProto.setAttribute = function (name, value) {
    name = lower(name);
    value = String(value);
    for (var i = 0; i < this.attributes.length; i++) {
      if (this.attributes[i].name === name) {
        this.attributes[i].value = value;
        return;
      }
    }
    this.attributes.push({ name: name, value: value });
  };
  FallbackElementProto.hasAttribute = function (name) {
    return this.getAttribute(name) !== null;
  };
  FallbackElementProto.removeAttribute = function (name) {
    name = lower(name);
    for (var i = 0; i < this.attributes.length; i++) {
      if (this.attributes[i].name === name) {
        this.attributes.splice(i, 1);
        return;
      }
    }
  };

  var FallbackCharacterDataProto = Object.create(FallbackNodeProto);
  Object.defineProperty(FallbackCharacterDataProto, 'nodeValue', {
    get: function () { return this.data; },
    set: function (v) { this.data = String(v); }
  });

  function fallbackNode(nodeType, ownerDocument, proto) {
    var node = Object.create(proto || FallbackNodeProto);
    node.nodeType = nodeType;
    node.ownerDocument = ownerDocument || null;
    node.parentNode = null;
    node.childNodes = [];
    node.attributes = [];
    return node;
  }

  function fallbackElement(tag, doc) {
    var el = fallbackNode(1, doc || null, FallbackElementProto);
    el.tagName = String(tag).toUpperCase();
    el.localName = lower(tag);
    el.nodeName = el.tagName;
    return el;
  }

  function fallbackTextNode(data, doc) {
    var node = fallbackNode(3, doc || null, FallbackCharacterDataProto);
    node.data = String(data);
    node.nodeName = '#text';
    return node;
  }

  function fallbackCommentNode(data, doc) {
    var node = fallbackNode(8, doc || null, FallbackCharacterDataProto);
    node.data = String(data);
    node.nodeName = '#comment';
    return node;
  }

  function fallbackDocument() {
    var doc = fallbackNode(9, null);
    doc.ownerDocument = null;
    doc.nodeName = '#document';
    doc.doctype = null;
    doc.title = '';
    var html = fallbackElement('html', doc);
    var head = fallbackElement('head', doc);
    var body = fallbackElement('body', doc);
    html.appendChild(head);
    html.appendChild(body);
    doc.appendChild(html);
    Object.defineProperty(doc, 'documentElement', {
      get: function () {
        for (var i = 0; i < doc.childNodes.length; i++) {
          if (doc.childNodes[i].nodeType === 1) return doc.childNodes[i];
        }
        return null;
      }
    });
    Object.defineProperty(doc, 'head', {
      get: function () {
        var root = doc.documentElement;
        if (!root) return null;
        for (var i = 0; i < root.childNodes.length; i++) {
          if (tagOf(root.childNodes[i]) === 'head') return root.childNodes[i];
        }
        return null;
      }
    });
    Object.defineProperty(doc, 'body', {
      get: function () {
        var root = doc.documentElement;
        if (!root) return null;
        for (var i = 0; i < root.childNodes.length; i++) {
          var t = tagOf(root.childNodes[i]);
          if (t === 'body' || t === 'frameset') return root.childNodes[i];
        }
        return null;
      }
    });
    return doc;
  }

  var fallbackDom = {
    createElement: function (tag, doc) { return fallbackElement(tag, doc); },
    createTextNode: function (data, doc) { return fallbackTextNode(data, doc); },
    createComment: function (data, doc) { return fallbackCommentNode(data, doc); },
    createDocumentFragment: function (doc) {
      var frag = fallbackNode(11, doc || null);
      frag.nodeName = '#document-fragment';
      return frag;
    },
    createDocument: function () { return fallbackDocument(); }
  };

  // 執行期才取 B.dom；缺任何必要工廠就用 fallback（不快取，
  // 因為 dom 模組可能在 html 之後才載入）。
  function getDom() {
    var dom = B.dom;
    if (dom &&
        typeof dom.createElement === 'function' &&
        typeof dom.createTextNode === 'function' &&
        typeof dom.createComment === 'function' &&
        typeof dom.createDocument === 'function') {
      return dom;
    }
    return fallbackDom;
  }

  function tagOf(node) {
    if (!node || node.nodeType !== 1) return '';
    // 契約保證 localName 為小寫，直接回傳（熱路徑免配置字串）。
    if (node.localName) return node.localName;
    if (node.tagName) return lower(node.tagName);
    return '';
  }

  function childrenOf(node) {
    if (!node || !node.childNodes) return [];
    // 複製一份，避免遍歷時被修改影響。
    var out = [];
    for (var i = 0; i < node.childNodes.length; i++) out.push(node.childNodes[i]);
    return out;
  }

  function appendChildTo(parent, child) {
    if (!parent || !child) return child;
    if (typeof parent.appendChild === 'function') {
      try { return parent.appendChild(child); } catch (e) { /* 走手動 */ }
    }
    if (child.parentNode) removeFromParent(child);
    if (!parent.childNodes) parent.childNodes = [];
    parent.childNodes.push(child);
    child.parentNode = parent;
    return child;
  }

  function insertBeforeNode(parent, child, ref) {
    if (!ref) return appendChildTo(parent, child);
    if (typeof parent.insertBefore === 'function') {
      try { return parent.insertBefore(child, ref); } catch (e) { /* 手動 */ }
    }
    if (child.parentNode) removeFromParent(child);
    if (!parent.childNodes) parent.childNodes = [];
    var idx = parent.childNodes.indexOf(ref);
    if (idx === -1) parent.childNodes.push(child);
    else parent.childNodes.splice(idx, 0, child);
    child.parentNode = parent;
    return child;
  }

  function removeFromParent(child) {
    var parent = child && child.parentNode;
    if (!parent) return child;
    if (typeof parent.removeChild === 'function') {
      try { return parent.removeChild(child); } catch (e) { /* 手動 */ }
    }
    if (parent.childNodes) {
      var idx = parent.childNodes.indexOf(child);
      if (idx !== -1) parent.childNodes.splice(idx, 1);
    }
    child.parentNode = null;
    return child;
  }

  function getAttr(el, name) {
    if (!el) return null;
    if (typeof el.getAttribute === 'function') {
      try { return el.getAttribute(name); } catch (e) { /* 查陣列 */ }
    }
    var attrs = el.attributes || [];
    for (var i = 0; i < attrs.length; i++) {
      if (attrs[i].name === name) return attrs[i].value;
    }
    var key = lower(name);
    for (var j = 0; j < attrs.length; j++) {
      if (lower(attrs[j].name) === key) return attrs[j].value;
    }
    return null;
  }

  function setAttr(el, name, value) {
    if (typeof el.setAttribute === 'function') {
      try { el.setAttribute(name, value); return; } catch (e) { /* 手動 */ }
    }
    if (!el.attributes) el.attributes = [];
    for (var i = 0; i < el.attributes.length; i++) {
      if (el.attributes[i].name === name) {
        el.attributes[i].value = String(value);
        return;
      }
    }
    el.attributes.push({ name: lower(name), value: String(value) });
  }

  function hasAttr(el, name) {
    return getAttr(el, name) !== null;
  }

  // 把 token 屬性套到元素；mergeOnly 時只補缺的（重複 html/body 標籤）。
  function applyAttributes(el, attributes, mergeOnly) {
    if (!el || !attributes) return;
    for (var i = 0; i < attributes.length; i++) {
      var attr = attributes[i];
      if (mergeOnly && hasAttr(el, attr.name)) continue;
      setAttr(el, attr.name, attr.value);
    }
  }

  function cloneElementShallow(dom, el, doc) {
    var clone = dom.createElement(tagOf(el), doc);
    var attrs = el.attributes || [];
    for (var i = 0; i < attrs.length; i++) {
      setAttr(clone, attrs[i].name, attrs[i].value);
    }
    return clone;
  }

  function textDataOf(node) {
    if (!node) return '';
    if (typeof node.data === 'string') return node.data;
    if (typeof node.nodeValue === 'string') return node.nodeValue;
    return '';
  }

  function setTextData(node, value) {
    try { node.data = value; } catch (e) { /* 唯讀則忽略 */ }
    try { node.nodeValue = value; } catch (e) { /* 同上 */ }
  }

  function textContentOf(node) {
    if (!node) return '';
    if (node.nodeType === 3 || node.nodeType === 4) return textDataOf(node);
    if (node.nodeType === 8) return textDataOf(node);
    // 迭代式深度優先（避免深巢狀文件遞迴爆棧）。
    var out = '';
    var stack = [node];
    while (stack.length) {
      var current = stack.pop();
      if (current !== node) {
        if (current.nodeType === 3 || current.nodeType === 4) {
          out += textDataOf(current);
          continue;
        }
        if (current.nodeType === 8) continue;
      }
      var container = current;
      if (tagOf(current) === 'template') {
        container = templateContentOf(current) || current;
      }
      var kids = childrenOf(container);
      for (var i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    }
    return out;
  }

  // template 的 content fragment（驗證形狀：某些 DOM 實作把
  // content 做成反射字串屬性，此時改用 _content 存放）。
  function templateContentOf(el) {
    if (!el) return null;
    var c = null;
    try { c = el.content; } catch (e) { c = null; }
    if (c && typeof c === 'object' && Array.isArray(c.childNodes)) return c;
    if (el._content && Array.isArray(el._content.childNodes)) {
      return el._content;
    }
    return null;
  }

  function findChildElement(node, tag) {
    var kids = childrenOf(node);
    for (var i = 0; i < kids.length; i++) {
      if (tagOf(kids[i]) === tag) return kids[i];
    }
    return null;
  }

  /* ================================================================
   * 七、Tree construction（建樹與錯誤回復）
   *
   * Parser 物件狀態：
   *   doc / stack（open elements）/ afe（active formatting elements，
   *   null 為 marker）/ mode（insertion mode）/ formPointer /
   *   headPointer / bodyPointer / htmlPointer / templateStack /
   *   framesetOk / ignoreNewline / fosterParenting / errors
   *
   * Insertion modes：beforeHtml → beforeHead → inHead → afterHead →
   * inBody → afterBody → afterAfterBody。表格與 select 的上下文
   * 在 inBody 內依 stack 頂端分派（近似 inTable/inSelect 等模式），
   * 因為巢狀表格/select/template 組合下，依 stack 判斷比模式切換
   * 更不容易遺失上下文；行為差異見檔尾限制說明。
   * ================================================================ */

  // quirks 判斷用的 publicId 前綴（節錄標準清單中最常見者）。
  var QUIRKS_PUBLIC_ID_PREFIXES = [
    '+//silmaril//dtd html pro v0r11 19970101//',
    '-//advasoft ltd//dtd html 3.0 aswedit + extensions//',
    '-//as//dtd html 3.0 aswedit + extensions//',
    '-//ietf//dtd html 2.0 level 1//',
    '-//ietf//dtd html 2.0 level 2//',
    '-//ietf//dtd html 2.0 strict level 1//',
    '-//ietf//dtd html 2.0 strict level 2//',
    '-//ietf//dtd html 2.0 strict//',
    '-//ietf//dtd html 2.0//',
    '-//ietf//dtd html 2.1e//',
    '-//ietf//dtd html 3.0//',
    '-//ietf//dtd html 3.2 final//',
    '-//ietf//dtd html 3.2//',
    '-//ietf//dtd html 3//',
    '-//ietf//dtd html level 0//',
    '-//ietf//dtd html level 1//',
    '-//ietf//dtd html level 2//',
    '-//ietf//dtd html level 3//',
    '-//ietf//dtd html strict level 0//',
    '-//ietf//dtd html strict level 1//',
    '-//ietf//dtd html strict level 2//',
    '-//ietf//dtd html strict level 3//',
    '-//ietf//dtd html strict//',
    '-//ietf//dtd html//',
    '-//metrius//dtd metrius presentational//',
    '-//microsoft//dtd internet explorer 2.0 html strict//',
    '-//microsoft//dtd internet explorer 2.0 html//',
    '-//microsoft//dtd internet explorer 2.0 tables//',
    '-//microsoft//dtd internet explorer 3.0 html strict//',
    '-//microsoft//dtd internet explorer 3.0 html//',
    '-//microsoft//dtd internet explorer 3.0 tables//',
    '-//netscape comm. corp.//dtd html//',
    '-//netscape comm. corp.//dtd strict html//',
    '-//o\'reilly and associates//dtd html 2.0//',
    '-//o\'reilly and associates//dtd html extended 1.0//',
    '-//o\'reilly and associates//dtd html extended relaxed 1.0//',
    '-//softquad software//dtd hotmetal pro 6.0::19990601::extensions to html 4.0//',
    '-//softquad//dtd hotmetal pro 4.0::19971010::extensions to html 4.0//',
    '-//spyglass//dtd html 2.0 extended//',
    '-//sq//dtd html 2.0 hotmetal + extensions//',
    '-//sun microsystems corp.//dtd hotjava html//',
    '-//sun microsystems corp.//dtd hotjava strict html//',
    '-//w3c//dtd html 3 1995-03-24//',
    '-//w3c//dtd html 3.2 draft//',
    '-//w3c//dtd html 3.2 final//',
    '-//w3c//dtd html 3.2//',
    '-//w3c//dtd html 3.2s draft//',
    '-//w3c//dtd html 4.0 frameset//',
    '-//w3c//dtd html 4.0 transitional//',
    '-//w3c//dtd html experimental 19960712//',
    '-//w3c//dtd html experimental 970421//',
    '-//w3c//dtd w3 html//',
    '-//w3o//dtd w3 html 3.0//',
    '-//webtechs//dtd mozilla html 2.0//',
    '-//webtechs//dtd mozilla html//'
  ];
  var QUIRKS_PUBLIC_ID_EXACT = [
    '-//w3o//dtd w3 html strict 3.0//en',
    '-/w3c/dtd html 4.0 transitional/en',
    'html'
  ];
  var LIMITED_QUIRKS_PUBLIC_ID_PREFIXES = [
    '-//w3c//dtd xhtml 1.0 frameset//',
    '-//w3c//dtd xhtml 1.0 transitional//'
  ];

  function computeQuirks(doctype) {
    if (!doctype) return 'quirks';
    if (doctype.forceQuirks) return 'quirks';
    if (lower(doctype.name || '') !== 'html') return 'quirks';
    var pub = doctype.publicId == null ? null : lower(doctype.publicId);
    var sys = doctype.systemId == null ? null : lower(doctype.systemId);
    if (pub !== null) {
      var i;
      for (i = 0; i < QUIRKS_PUBLIC_ID_EXACT.length; i++) {
        if (pub === QUIRKS_PUBLIC_ID_EXACT[i]) return 'quirks';
      }
      for (i = 0; i < QUIRKS_PUBLIC_ID_PREFIXES.length; i++) {
        if (startsWith(pub, QUIRKS_PUBLIC_ID_PREFIXES[i])) return 'quirks';
      }
      if (sys === null &&
          (startsWith(pub, '-//w3c//dtd html 4.01 frameset//') ||
           startsWith(pub, '-//w3c//dtd html 4.01 transitional//'))) {
        return 'quirks';
      }
      for (i = 0; i < LIMITED_QUIRKS_PUBLIC_ID_PREFIXES.length; i++) {
        if (startsWith(pub, LIMITED_QUIRKS_PUBLIC_ID_PREFIXES[i])) {
          return 'limited-quirks';
        }
      }
      if (sys !== null &&
          (startsWith(pub, '-//w3c//dtd html 4.01 frameset//') ||
           startsWith(pub, '-//w3c//dtd html 4.01 transitional//'))) {
        return 'limited-quirks';
      }
    }
    if (sys === 'http://www.ibm.com/data/dtd/v11/ibmxhtml1-transitional.dtd') {
      return 'quirks';
    }
    return 'no-quirks';
  }

  function Parser(options) {
    options = options || {};
    this.dom = getDom();
    this.fragment = !!options.fragment;
    this.contextTag = options.contextTag ? lower(options.contextTag) : null;
    this.doc = options.doc || this.dom.createDocument();
    this.stack = [];
    this.afe = [];
    this.mode = 'beforeHtml';
    this.errors = [];
    this.formPointer = null;
    this.headPointer = null;
    this.bodyPointer = null;
    this.htmlPointer = null;
    this.templateStack = [];
    this.framesetOk = true;
    this.ignoreNewline = false;
    this.fosterParenting = false;
    this.doctypeSeen = false;
    this.fragmentRoot = null;
    this.protectBottom = false;
    this.currentToken = null;
  }

  Parser.prototype.error = function (message, token) {
    this.errors.push({
      message: message,
      line: token ? token.line : 1,
      col: token ? token.col : 1
    });
  };

  Parser.prototype.currentNode = function () {
    return this.stack.length ? this.stack[this.stack.length - 1] : null;
  };

  Parser.prototype.currentTag = function () {
    return tagOf(this.currentNode());
  };

  Parser.prototype.createElement = function (tag, attributes) {
    var el = this.dom.createElement(tag, this.doc);
    if (attributes) applyAttributes(el, attributes, false);
    return el;
  };

  /* ---------- 結構保證：html / head / body ---------- */

  Parser.prototype.ensureHtml = function (attributes) {
    if (this.htmlPointer) {
      if (attributes) applyAttributes(this.htmlPointer, attributes, true);
      return this.htmlPointer;
    }
    var existing = null;
    try { existing = this.doc.documentElement; } catch (e) { existing = null; }
    if (!existing) existing = findChildElement(this.doc, 'html');
    if (existing && tagOf(existing) === 'html') {
      this.htmlPointer = existing;
      if (attributes) applyAttributes(existing, attributes, true);
      return existing;
    }
    var html = this.createElement('html', attributes);
    appendChildTo(this.doc, html);
    this.htmlPointer = html;
    return html;
  };

  Parser.prototype.ensureHead = function (attributes) {
    var html = this.ensureHtml(null);
    if (this.headPointer) {
      if (attributes) applyAttributes(this.headPointer, attributes, true);
      return this.headPointer;
    }
    var existing = null;
    try { existing = this.doc.head; } catch (e) { existing = null; }
    if (!existing || tagOf(existing) !== 'head') {
      existing = findChildElement(html, 'head');
    }
    if (existing) {
      this.headPointer = existing;
      if (attributes) applyAttributes(existing, attributes, true);
      return existing;
    }
    var head = this.createElement('head', attributes);
    var body = findChildElement(html, 'body') ||
      findChildElement(html, 'frameset');
    if (body) insertBeforeNode(html, head, body);
    else appendChildTo(html, head);
    this.headPointer = head;
    return head;
  };

  Parser.prototype.ensureBody = function (attributes) {
    var html = this.ensureHtml(null);
    this.ensureHead(null);
    if (this.bodyPointer) {
      if (attributes) applyAttributes(this.bodyPointer, attributes, true);
      return this.bodyPointer;
    }
    var existing = null;
    try { existing = this.doc.body; } catch (e) { existing = null; }
    if (!existing || (tagOf(existing) !== 'body' &&
        tagOf(existing) !== 'frameset')) {
      existing = findChildElement(html, 'body') ||
        findChildElement(html, 'frameset');
    }
    if (existing) {
      this.bodyPointer = existing;
      if (attributes) applyAttributes(existing, attributes, true);
      return existing;
    }
    var body = this.createElement('body', attributes);
    appendChildTo(html, body);
    this.bodyPointer = body;
    return body;
  };

  /* ---------- 插入位置（含 foster parenting 與 template） ---------- */

  // 回傳 {parent, before}：before 為 null 表示 append。
  Parser.prototype.appropriatePlace = function () {
    var current = this.currentNode();
    if (this.fosterParenting && current) {
      var ct = tagOf(current);
      if (ct === 'table' || ct === 'tbody' || ct === 'thead' ||
          ct === 'tfoot' || ct === 'tr') {
        // 找 stack 中最後一個 table。
        var table = null;
        var tableIndex = -1;
        for (var i = this.stack.length - 1; i >= 0; i--) {
          if (tagOf(this.stack[i]) === 'table') {
            table = this.stack[i];
            tableIndex = i;
            break;
          }
        }
        if (table) {
          if (table.parentNode) {
            return { parent: table.parentNode, before: table };
          }
          if (tableIndex > 0) {
            return { parent: this.stack[tableIndex - 1], before: null };
          }
          // fragment 中 table 是根：foster 內容放進 table 開頭，
          // 讓它留在回傳的節點集合裡（見檔尾限制說明）。
          var first = childrenOf(table)[0] || null;
          return { parent: table, before: first };
        }
      }
    }
    if (!current) {
      return { parent: this.fragmentRoot || this.doc, before: null };
    }
    if (tagOf(current) === 'template') {
      return { parent: this.templateContent(current), before: null };
    }
    return { parent: current, before: null };
  };

  Parser.prototype.templateContent = function (templateEl) {
    var existing = templateContentOf(templateEl);
    if (existing) return existing;
    var frag = null;
    if (typeof this.dom.createDocumentFragment === 'function') {
      try { frag = this.dom.createDocumentFragment(this.doc); }
      catch (e) { frag = null; }
    }
    if (!frag || !Array.isArray(frag.childNodes)) {
      frag = fallbackDom.createDocumentFragment(this.doc);
    }
    // 優先把 fragment 掛在 .content（標準位置）；若該屬性是
    // 反射字串等不相容實作，以 own property 覆蓋之，
    // 最後退路才是 _content。
    try {
      Object.defineProperty(templateEl, 'content', {
        value: frag, writable: true, configurable: true, enumerable: true
      });
    } catch (e) { /* 往下走 _content */ }
    if (templateContentOf(templateEl) !== frag) {
      try { templateEl.content = frag; } catch (e) { /* 忽略 */ }
    }
    if (templateContentOf(templateEl) !== frag) {
      templateEl._content = frag;
    }
    return frag;
  };

  Parser.prototype.insertNode = function (node) {
    var place = this.appropriatePlace();
    if (place.before) insertBeforeNode(place.parent, node, place.before);
    else appendChildTo(place.parent, node);
    return node;
  };

  Parser.prototype.insertElement = function (tag, attributes, push) {
    var el = this.createElement(tag, attributes);
    this.insertNode(el);
    if (push) this.stack.push(el);
    return el;
  };

  // 插入文字：與相鄰文字節點合併（foster 位置亦然）。
  Parser.prototype.insertText = function (data) {
    if (!data) return null;
    var place = this.appropriatePlace();
    var parent = place.parent;
    var kids = parent.childNodes || [];
    var prev = null;
    if (place.before) {
      var idx = kids.indexOf(place.before);
      prev = idx > 0 ? kids[idx - 1] : null;
    } else {
      prev = kids.length ? kids[kids.length - 1] : null;
    }
    if (prev && prev.nodeType === 3) {
      setTextData(prev, textDataOf(prev) + data);
      return prev;
    }
    var node = this.dom.createTextNode(data, this.doc);
    if (place.before) insertBeforeNode(parent, node, place.before);
    else appendChildTo(parent, node);
    return node;
  };

  Parser.prototype.insertComment = function (data, parentOverride) {
    var node = this.dom.createComment(data, this.doc);
    if (parentOverride) {
      appendChildTo(parentOverride, node);
      return node;
    }
    this.insertNode(node);
    return node;
  };

  /* ---------- stack 操作與 scope 判斷 ---------- */

  Parser.prototype.stackIndexOfTag = function (tag) {
    for (var i = this.stack.length - 1; i >= 0; i--) {
      if (tagOf(this.stack[i]) === tag) return i;
    }
    return -1;
  };

  Parser.prototype.inStack = function (el) {
    return this.stack.indexOf(el) !== -1;
  };

  // 從頂端往下找 tags 之一；先碰到 scope 邊界（且不在 tags 內）就停。
  Parser.prototype.hasInScope = function (tags, scopeSet) {
    var single = typeof tags === 'string' ? tags : null;
    for (var i = this.stack.length - 1; i >= 0; i--) {
      var t = tagOf(this.stack[i]);
      if (single !== null ? t === single : tags.indexOf(t) !== -1) {
        return true;
      }
      if (scopeSet && scopeSet.has(t)) return false;
    }
    return false;
  };

  Parser.prototype.hasElementInScope = function (el, scopeSet) {
    for (var i = this.stack.length - 1; i >= 0; i--) {
      if (this.stack[i] === el) return true;
      if (scopeSet && scopeSet.has(tagOf(this.stack[i]))) return false;
    }
    return false;
  };

  Parser.prototype.hasInButtonScope = function (tags) {
    return this.hasInScope(tags, SCOPE_BUTTON);
  };
  Parser.prototype.hasInListItemScope = function (tags) {
    return this.hasInScope(tags, SCOPE_LIST_ITEM);
  };
  Parser.prototype.hasInTableScope = function (tags) {
    return this.hasInScope(tags, SCOPE_TABLE);
  };
  Parser.prototype.hasInSelectScope = function (tags) {
    if (typeof tags === 'string') tags = [tags];
    for (var i = this.stack.length - 1; i >= 0; i--) {
      var t = tagOf(this.stack[i]);
      if (tags.indexOf(t) !== -1) return true;
      if (t !== 'optgroup' && t !== 'option') return false;
    }
    return false;
  };

  Parser.prototype.minStackDepth = function () {
    return this.protectBottom ? 1 : 0;
  };

  Parser.prototype.popNode = function () {
    if (this.stack.length <= this.minStackDepth()) return null;
    return this.stack.pop();
  };

  // Pop 直到 tag 被 pop 掉（含）。回傳被 pop 的元素或 null。
  Parser.prototype.popUntilTag = function (tag) {
    var min = this.minStackDepth();
    for (var i = this.stack.length - 1; i >= min; i--) {
      if (tagOf(this.stack[i]) === tag) {
        var el = this.stack[i];
        this.stack.length = i;
        return el;
      }
    }
    return null;
  };

  Parser.prototype.popUntilAnyTag = function (tags) {
    var min = this.minStackDepth();
    for (var i = this.stack.length - 1; i >= min; i--) {
      if (tags.indexOf(tagOf(this.stack[i])) !== -1) {
        var el = this.stack[i];
        this.stack.length = i;
        return el;
      }
    }
    return null;
  };

  Parser.prototype.popUntilElement = function (el) {
    var idx = this.stack.indexOf(el);
    if (idx === -1 || idx < this.minStackDepth()) return null;
    this.stack.length = idx;
    return el;
  };

  Parser.prototype.removeFromStack = function (el) {
    var idx = this.stack.indexOf(el);
    if (idx !== -1 && idx >= this.minStackDepth()) {
      this.stack.splice(idx, 1);
    }
  };

  // 產生隱含結束標籤：頂端若在 IMPLIED_END_TAGS（且不是 exclude）就 pop。
  Parser.prototype.generateImpliedEndTags = function (excludeTag, thorough) {
    var set = thorough ? IMPLIED_END_TAGS_THOROUGH : IMPLIED_END_TAGS;
    var min = this.minStackDepth();
    while (this.stack.length > min) {
      var t = this.currentTag();
      if (t !== excludeTag && set.has(t)) this.stack.pop();
      else break;
    }
  };

  // 清 stack 回到某組上下文（例如 table context：html/table/template）。
  Parser.prototype.clearStackBackTo = function (contextTags) {
    var min = this.minStackDepth();
    while (this.stack.length > min) {
      var t = this.currentTag();
      if (contextTags.indexOf(t) !== -1) break;
      this.stack.pop();
    }
  };

  /* ---------- active formatting elements ---------- */

  Parser.prototype.pushAfeMarker = function () {
    this.afe.push(null);
  };

  Parser.prototype.clearAfeToMarker = function () {
    while (this.afe.length) {
      var entry = this.afe.pop();
      if (entry === null) break;
    }
  };

  Parser.prototype.pushAfe = function (el) {
    // Noah's Ark：同 tag + 同屬性最多留 3 個，移除最早者。
    var tag = tagOf(el);
    var identical = [];
    for (var i = this.afe.length - 1; i >= 0; i--) {
      var entry = this.afe[i];
      if (entry === null) break;
      if (tagOf(entry) === tag && attributesEqual(entry, el)) {
        identical.push(i);
      }
    }
    if (identical.length >= 3) {
      this.afe.splice(identical[identical.length - 1], 1);
    }
    this.afe.push(el);
  };

  function attributesEqual(a, b) {
    var aa = a.attributes || [];
    var bb = b.attributes || [];
    if (aa.length !== bb.length) return false;
    for (var i = 0; i < aa.length; i++) {
      if (getAttr(b, aa[i].name) !== aa[i].value) return false;
    }
    return true;
  }

  Parser.prototype.removeFromAfe = function (el) {
    var idx = this.afe.indexOf(el);
    if (idx !== -1) this.afe.splice(idx, 1);
  };

  Parser.prototype.lastAfeAfterMarker = function (tag) {
    for (var i = this.afe.length - 1; i >= 0; i--) {
      var entry = this.afe[i];
      if (entry === null) return null;
      if (tagOf(entry) === tag) return entry;
    }
    return null;
  };

  // 重建 active formatting elements：插入文字/行內元素前，
  // 把已被區塊關閉但仍在清單中的 formatting 元素重新開啟。
  Parser.prototype.reconstructAfe = function () {
    if (!this.afe.length) return;
    var i = this.afe.length - 1;
    var entry = this.afe[i];
    if (entry === null || this.inStack(entry)) return;
    // 往回找到第一個 marker 或已在 stack 中的元素之後的位置。
    while (i > 0) {
      i--;
      entry = this.afe[i];
      if (entry === null || this.inStack(entry)) {
        i++;
        break;
      }
      if (i === 0) break;
    }
    for (; i < this.afe.length; i++) {
      var clone = cloneElementShallow(this.dom, this.afe[i], this.doc);
      this.insertNode(clone);
      this.stack.push(clone);
      this.afe[i] = clone;
    }
  };

  // 簡化 adoption agency：處理 formatting 元素結束標籤的誤巢狀。
  // 關閉目標與其上方所有元素，再重新開啟上方被關閉的 formatting
  // 元素（更新 afe 指向 clone）。與標準差異：不搬移區塊子樹。
  Parser.prototype.adoptionAgency = function (tag, token) {
    var current = this.currentNode();
    if (current && tagOf(current) === tag &&
        this.afe.indexOf(current) === -1) {
      this.popNode();
      return;
    }
    for (var outer = 0; outer < 8; outer++) {
      var fmt = this.lastAfeAfterMarker(tag);
      if (!fmt) {
        // 清單中沒有：當作一般結束標籤處理。
        this.genericEndTag(tag, token);
        return;
      }
      if (!this.inStack(fmt)) {
        this.error('結束標籤 </' + tag + '> 沒有對應的開啟元素', token);
        this.removeFromAfe(fmt);
        return;
      }
      if (!this.hasElementInScope(fmt, SCOPE_DEFAULT)) {
        this.error('結束標籤 </' + tag + '> 不在 scope 內，已忽略', token);
        return;
      }
      var fmtIndex = this.stack.indexOf(fmt);
      if (fmtIndex === this.stack.length - 1) {
        this.popNode();
        this.removeFromAfe(fmt);
        return;
      }
      // 收集 fmt 上方的元素：formatting 者稍後重開，其餘直接關閉。
      var above = this.stack.slice(fmtIndex + 1);
      this.stack.length = fmtIndex;
      this.removeFromAfe(fmt);
      var reopenedAny = false;
      for (var j = 0; j < above.length; j++) {
        var el = above[j];
        if (FORMATTING_ELEMENTS.has(tagOf(el)) &&
            this.afe.indexOf(el) !== -1) {
          var clone = cloneElementShallow(this.dom, el, this.doc);
          this.insertNode(clone);
          this.stack.push(clone);
          this.afe[this.afe.indexOf(el)] = clone;
          reopenedAny = true;
        } else if (this.afe.indexOf(el) !== -1 &&
                   !FORMATTING_ELEMENTS.has(tagOf(el))) {
          this.removeFromAfe(el);
        }
      }
      if (!reopenedAny) return;
      // 重開後若目標 tag 仍有另一個 afe 條目（例如 <b><b></b>），
      // 繼續外層迴圈處理；否則結束。
      if (!this.lastAfeAfterMarker(tag)) return;
      if (this.currentTag() !== tag) return;
    }
  };

  /* ---------- 通用關閉輔助 ---------- */

  Parser.prototype.closePElement = function (token) {
    this.generateImpliedEndTags('p');
    if (this.currentTag() !== 'p') {
      this.error('關閉 <p> 時有其他元素未關閉', token);
    }
    this.popUntilTag('p');
  };

  Parser.prototype.closePIfInButtonScope = function (token) {
    if (this.hasInButtonScope('p')) {
      this.closePElement(token);
      return true;
    }
    return false;
  };

  Parser.prototype.genericEndTag = function (tag, token) {
    var min = this.minStackDepth();
    for (var i = this.stack.length - 1; i >= min; i--) {
      var node = this.stack[i];
      if (tagOf(node) === tag) {
        this.generateImpliedEndTags(tag);
        if (this.currentNode() !== node) {
          this.error('結束標籤 </' + tag + '> 與開啟元素不匹配', token);
        }
        this.popUntilElement(node);
        return true;
      }
      if (SPECIAL_ELEMENTS.has(tagOf(node))) {
        this.error('多餘的結束標籤 </' + tag + '>，已忽略', token);
        return false;
      }
    }
    this.error('多餘的結束標籤 </' + tag + '>，已忽略', token);
    return false;
  };

  // 區塊結束標籤：in scope 才關，否則忽略。
  Parser.prototype.blockEndTag = function (tag, token) {
    if (!this.hasInScope(tag, SCOPE_DEFAULT)) {
      this.error('多餘的結束標籤 </' + tag + '>，已忽略', token);
      return;
    }
    this.generateImpliedEndTags(null);
    if (this.currentTag() !== tag) {
      this.error('結束標籤 </' + tag + '> 與開啟元素不匹配', token);
    }
    this.popUntilTag(tag);
  };

  /* ---------- template / select / table 上下文判斷 ---------- */

  Parser.prototype.insertTemplate = function (token) {
    var el = this.insertElement('template', token.attributes, true);
    this.templateContent(el); // 先建 content fragment
    this.templateStack.push(el);
    this.pushAfeMarker();
    this.framesetOk = false;
    return el;
  };

  Parser.prototype.endTemplate = function (token) {
    if (!this.templateStack.length) {
      this.error('多餘的結束標籤 </template>，已忽略', token);
      return;
    }
    this.generateImpliedEndTags(null, true);
    this.popUntilTag('template');
    this.clearAfeToMarker();
    this.templateStack.pop();
  };

  Parser.prototype.isInSelect = function () {
    for (var i = this.stack.length - 1; i >= 0; i--) {
      var t = tagOf(this.stack[i]);
      if (t === 'select') return true;
      if (t === 'option' || t === 'optgroup' || t === 'hr') continue;
      return false;
    }
    return false;
  };

  Parser.prototype.isInTableContext = function () {
    var t = this.currentTag();
    return t === 'table' || t === 'tbody' || t === 'thead' ||
      t === 'tfoot' || t === 'tr' || t === 'colgroup';
  };

  Parser.prototype.hasTableInScope = function () {
    if (this.hasInTableScope('table')) return true;
    // fragment：context 本身是表格結構時，根元素即表格上下文。
    if (this.fragment && this.fragmentRoot &&
        TABLE_STRUCTURE_ELEMENTS.has(tagOf(this.fragmentRoot))) {
      return true;
    }
    return false;
  };

  Parser.prototype.openCell = function () {
    for (var i = this.stack.length - 1; i >= 0; i--) {
      var t = tagOf(this.stack[i]);
      if (t === 'td' || t === 'th') return this.stack[i];
      if (t === 'tr' || t === 'table' || t === 'template' ||
          t === 'html' || t === 'caption') return null;
    }
    return null;
  };

  Parser.prototype.closeCell = function (token) {
    var cell = this.openCell();
    if (!cell) return false;
    this.generateImpliedEndTags(null);
    if (this.currentNode() !== cell) {
      this.error('關閉儲存格時有其他元素未關閉', token);
    }
    this.popUntilElement(cell);
    this.clearAfeToMarker();
    return true;
  };

  Parser.prototype.closeCaption = function (token) {
    if (!this.hasInTableScope('caption')) return false;
    this.generateImpliedEndTags(null);
    this.popUntilTag('caption');
    this.clearAfeToMarker();
    return true;
  };

  /* ---------- token 分派 ---------- */

  Parser.prototype.process = function (tokens) {
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      var guard = 0;
      while (this.processToken(token) === 'reprocess') {
        guard++;
        if (guard > 12) {
          this.error('內部錯誤：token 重複處理次數過多', token);
          break;
        }
      }
    }
  };

  Parser.prototype.processToken = function (token) {
    this.currentToken = token;

    // pre/textarea/listing 的前導換行剝除：只作用於緊接的文字 token。
    if (this.ignoreNewline) {
      this.ignoreNewline = false;
      if (token.type === 'text' && token.data.charAt(0) === '\n') {
        token = {
          type: 'text', data: token.data.slice(1),
          line: token.line, col: token.col
        };
        this.currentToken = token;
        if (token.data === '') return null;
      }
    }

    if (token.type === 'doctype') return this.handleDoctype(token);
    if (token.type === 'comment') return this.handleComment(token);

    // Raw text / RCDATA 元素開啟中：tokenizer 保證只會送文字與
    // 對應結束標籤（或 EOF），直接處理。
    var ct = this.currentTag();
    if (RAW_TEXT_ELEMENTS.has(ct) || RCDATA_ELEMENTS.has(ct) ||
        ct === 'plaintext') {
      if (token.type === 'text') {
        this.insertText(token.data);
        return null;
      }
      if (token.type === 'endTag' && token.tag === ct) {
        this.popNode();
        return null;
      }
      // 理論上不會發生；發生時照一般流程走。
    }

    if ((this.mode === 'inBody' || this.templateStack.length) &&
        this.isInSelect()) {
      return this.handleInSelect(token);
    }
    if ((this.mode === 'inBody' || this.templateStack.length) &&
        this.isInTableContext()) {
      return this.handleInTable(token);
    }

    switch (this.mode) {
      case 'beforeHtml': return this.handleBeforeHtml(token);
      case 'beforeHead': return this.handleBeforeHead(token);
      case 'inHead': return this.handleInHead(token);
      case 'afterHead': return this.handleAfterHead(token);
      case 'afterBody': return this.handleAfterBody(token, false);
      case 'afterAfterBody': return this.handleAfterBody(token, true);
      case 'inBody':
      default: return this.handleInBody(token);
    }
  };

  Parser.prototype.handleDoctype = function (token) {
    if (this.fragment) {
      this.error('fragment 中的 DOCTYPE 已忽略', token);
      return null;
    }
    if (this.mode !== 'beforeHtml' || this.doctypeSeen) {
      this.error('DOCTYPE 位置不正確或重複，已忽略', token);
      return null;
    }
    this.doctypeSeen = true;
    var doctype = {
      name: token.name || '',
      publicId: token.publicId == null ? null : token.publicId,
      systemId: token.systemId == null ? null : token.systemId,
      forceQuirks: !!token.forceQuirks
    };
    try { this.doc.doctype = doctype; } catch (e) { /* 唯讀時存底線版 */ }
    this.doc._doctype = doctype;
    if (doctype.name !== 'html') {
      this.error('DOCTYPE 名稱不是 "html"', token);
    }
    return null;
  };

  Parser.prototype.handleComment = function (token) {
    if (this.fragment) {
      this.insertComment(token.data);
      return null;
    }
    switch (this.mode) {
      case 'beforeHtml': {
        // 先確保 html 存在，才能把註解插到它前面（預建文件
        // 的 html 已在 doc 子節點中，直接 append 會跑到最後）。
        var html = this.ensureHtml(null);
        var node = this.dom.createComment(token.data, this.doc);
        if (html && html.parentNode === this.doc) {
          insertBeforeNode(this.doc, node, html);
        } else {
          appendChildTo(this.doc, node);
        }
        return null;
      }
      case 'afterBody':
        this.ensureHtml(null);
        this.insertComment(token.data, this.htmlPointer);
        return null;
      case 'afterAfterBody':
        this.insertComment(token.data, this.doc);
        return null;
      default:
        // inHead / afterHead / inBody（含 table、select 上下文：
        // 註解插入目前節點，不 foster）。
        if (!this.currentNode()) this.ensureHtml(null);
        if (!this.stack.length && this.htmlPointer) {
          this.insertComment(token.data, this.htmlPointer);
        } else {
          this.insertComment(token.data);
        }
        return null;
    }
  };

  /* ---------- beforeHtml / beforeHead / inHead / afterHead ---------- */

  // 把文字 token 拆成前導空白與其餘部分（head 前後模式用）。
  function splitLeadingWhitespace(data) {
    var i = 0;
    while (i < data.length && isWhitespace(data[i])) i++;
    return [data.slice(0, i), data.slice(i)];
  }

  Parser.prototype.handleBeforeHtml = function (token) {
    if (token.type === 'text') {
      var parts = splitLeadingWhitespace(token.data);
      if (parts[1] === '') return null; // 純空白忽略
      this.stack.push(this.ensureHtml(null));
      this.mode = 'beforeHead';
      this.currentToken = {
        type: 'text', data: parts[1], line: token.line, col: token.col
      };
      return this.processToken(this.currentToken) === 'reprocess'
        ? 'reprocess' : null;
    }
    if (token.type === 'startTag' && token.tag === 'html') {
      var html = this.ensureHtml(token.attributes);
      if (!this.inStack(html)) this.stack.push(html);
      this.mode = 'beforeHead';
      return null;
    }
    if (token.type === 'endTag' &&
        ['head', 'body', 'html', 'br'].indexOf(token.tag) === -1) {
      this.error('多餘的結束標籤 </' + token.tag + '>，已忽略', token);
      return null;
    }
    // 其他一切：隱含 <html> 後重新處理。
    this.stack.push(this.ensureHtml(null));
    this.mode = 'beforeHead';
    return 'reprocess';
  };

  Parser.prototype.handleBeforeHead = function (token) {
    if (token.type === 'text') {
      var parts = splitLeadingWhitespace(token.data);
      if (parts[1] === '') return null;
      var head = this.ensureHead(null);
      if (!this.inStack(head)) this.stack.push(head);
      this.mode = 'inHead';
      return this.processToken({
        type: 'text', data: parts[1], line: token.line, col: token.col
      });
    }
    if (token.type === 'startTag' && token.tag === 'html') {
      this.ensureHtml(token.attributes);
      return null;
    }
    if (token.type === 'startTag' && token.tag === 'head') {
      var headEl = this.ensureHead(token.attributes);
      if (!this.inStack(headEl)) this.stack.push(headEl);
      this.mode = 'inHead';
      return null;
    }
    if (token.type === 'endTag' &&
        ['head', 'body', 'html', 'br'].indexOf(token.tag) === -1) {
      this.error('多餘的結束標籤 </' + token.tag + '>，已忽略', token);
      return null;
    }
    // 其他一切：隱含 <head> 後重新處理（inHead 會決定去留）。
    var implied = this.ensureHead(null);
    if (!this.inStack(implied)) this.stack.push(implied);
    this.mode = 'inHead';
    return 'reprocess';
  };

  Parser.prototype.handleInHead = function (token) {
    var ct = this.currentTag();

    if (token.type === 'text') {
      // noscript（scripting 關閉假設）/ template 內文字直接插入。
      if (ct === 'noscript' || ct === 'template' || this.templateStack.length) {
        this.insertText(token.data);
        return null;
      }
      var parts = splitLeadingWhitespace(token.data);
      if (parts[0]) this.insertText(parts[0]);
      if (parts[1] === '') return null;
      // 非空白文字：關閉 head，往後重新處理。
      this.popUntilTag('head');
      this.mode = 'afterHead';
      return this.processToken({
        type: 'text', data: parts[1], line: token.line, col: token.col
      });
    }

    if (token.type === 'startTag') {
      var tag = token.tag;
      if (tag === 'html') {
        this.ensureHtml(token.attributes);
        return null;
      }
      if (tag === 'head') {
        this.error('巢狀 <head> 已忽略', token);
        return null;
      }
      if (tag === 'base' || tag === 'basefont' || tag === 'bgsound' ||
          tag === 'link' || tag === 'meta') {
        this.insertElement(tag, token.attributes, false);
        return null;
      }
      if (tag === 'title' || tag === 'style' || tag === 'script' ||
          tag === 'noscript' || tag === 'noframes') {
        this.insertElement(tag, token.attributes, true);
        return null;
      }
      if (tag === 'template') {
        this.insertTemplate(token);
        return null;
      }
      if (ct === 'noscript') {
        // noscript 內的一般元素：照常巢狀（scripting 關閉假設）。
        if (VOID_ELEMENTS.has(tag)) {
          this.insertElement(tag, token.attributes, false);
        } else {
          this.insertElement(tag, token.attributes, true);
        }
        return null;
      }
      if (this.templateStack.length) {
        // template 內容在 head 中：交給 inBody 規則建樹，
        // 但模式維持 inHead（template 結束後回到 head）。
        return this.handleInBody(token);
      }
      // 其他起始標籤：關閉 head，重新處理。
      this.popUntilTag('head');
      this.mode = 'afterHead';
      return 'reprocess';
    }

    if (token.type === 'endTag') {
      var etag = token.tag;
      if (etag === 'head') {
        if (this.templateStack.length) {
          this.error('template 內的 </head> 已忽略', token);
          return null;
        }
        this.popUntilTag('head');
        this.mode = 'afterHead';
        return null;
      }
      if (etag === 'template') {
        this.endTemplate(token);
        return null;
      }
      if (etag === 'noscript' || etag === 'noframes' ||
          etag === 'style' || etag === 'script' || etag === 'title') {
        if (this.stackIndexOfTag(etag) !== -1) this.popUntilTag(etag);
        else this.error('多餘的結束標籤 </' + etag + '>，已忽略', token);
        return null;
      }
      if (this.templateStack.length) {
        return this.handleInBody(token);
      }
      if (ct === 'noscript') {
        this.genericEndTag(etag, token);
        return null;
      }
      if (etag === 'body' || etag === 'html' || etag === 'br') {
        this.popUntilTag('head');
        this.mode = 'afterHead';
        return 'reprocess';
      }
      this.error('head 中的多餘結束標籤 </' + etag + '>，已忽略', token);
      return null;
    }
    return null;
  };

  Parser.prototype.handleAfterHead = function (token) {
    if (token.type === 'text') {
      var parts = splitLeadingWhitespace(token.data);
      // afterHead 的空白在標準中會進 body；這裡忽略前導空白，
      // 非空白則隱含 body（差異只影響 body 開頭空白節點）。
      if (parts[1] === '') return null;
      var body = this.ensureBody(null);
      if (!this.inStack(body)) this.stack.push(body);
      this.mode = 'inBody';
      this.framesetOk = false;
      return this.processToken({
        type: 'text', data: parts[1], line: token.line, col: token.col
      });
    }
    if (token.type === 'startTag') {
      var tag = token.tag;
      if (tag === 'html') {
        this.ensureHtml(token.attributes);
        return null;
      }
      if (tag === 'body') {
        var bodyEl = this.ensureBody(token.attributes);
        if (!this.inStack(bodyEl)) this.stack.push(bodyEl);
        this.mode = 'inBody';
        this.framesetOk = false;
        return null;
      }
      if (tag === 'frameset') {
        // 預建文件可能已有空 body：frameset 取代它。
        var emptyBody = findChildElement(this.htmlPointer, 'body');
        if (emptyBody && childrenOf(emptyBody).length === 0) {
          removeFromParent(emptyBody);
        }
        var fs = this.createElement('frameset', token.attributes);
        appendChildTo(this.htmlPointer, fs);
        this.bodyPointer = fs;
        this.stack.push(fs);
        this.mode = 'inBody';
        return null;
      }
      if (HEAD_ELEMENTS.has(tag)) {
        // 遲到的 head 元素：把 head 推回 stack，用 inHead 規則處理。
        // 之後的 body 內容會在 inHead 中把 head 關掉再進 afterHead。
        var head = this.ensureHead(null);
        if (!this.inStack(head)) this.stack.push(head);
        this.mode = 'inHead';
        return 'reprocess';
      }
      if (tag === 'head') {
        this.error('多餘的 <head> 已忽略', token);
        return null;
      }
      // 其他一切：隱含 body。
      var impliedBody = this.ensureBody(null);
      if (!this.inStack(impliedBody)) this.stack.push(impliedBody);
      this.mode = 'inBody';
      return 'reprocess';
    }
    if (token.type === 'endTag') {
      if (token.tag === 'template') {
        this.endTemplate(token);
        return null;
      }
      if (token.tag === 'body' || token.tag === 'html' ||
          token.tag === 'br') {
        var b = this.ensureBody(null);
        if (!this.inStack(b)) this.stack.push(b);
        this.mode = 'inBody';
        return 'reprocess';
      }
      this.error('多餘的結束標籤 </' + token.tag + '>，已忽略', token);
      return null;
    }
    return null;
  };

  Parser.prototype.handleAfterBody = function (token, afterHtml) {
    if (token.type === 'text' && isAllWhitespace(token.data)) {
      // body 後的空白併入 body（inBody 規則）。
      if (this.bodyPointer && !this.inStack(this.bodyPointer)) {
        this.stack.push(this.bodyPointer);
      }
      this.insertText(token.data);
      return null;
    }
    if (token.type === 'startTag' && token.tag === 'html') {
      this.ensureHtml(token.attributes);
      return null;
    }
    if (token.type === 'endTag' && token.tag === 'html' && !afterHtml) {
      this.mode = 'afterAfterBody';
      return null;
    }
    this.error('</body> 之後仍有內容，已移回 body 內', token);
    this.mode = 'inBody';
    if (this.bodyPointer && !this.inStack(this.bodyPointer)) {
      // 確保 stack 形狀為 html > body > ...
      this.stack.length = 0;
      if (this.htmlPointer) this.stack.push(this.htmlPointer);
      this.stack.push(this.bodyPointer);
    }
    return 'reprocess';
  };

  /* ---------- inSelect ---------- */

  Parser.prototype.handleInSelect = function (token) {
    if (token.type === 'text') {
      this.insertText(token.data);
      return null;
    }
    if (token.type === 'startTag') {
      var tag = token.tag;
      if (tag === 'html') {
        this.ensureHtml(token.attributes);
        return null;
      }
      if (tag === 'option') {
        if (this.currentTag() === 'option') this.popNode();
        this.insertElement('option', token.attributes, true);
        return null;
      }
      if (tag === 'optgroup') {
        if (this.currentTag() === 'option') this.popNode();
        if (this.currentTag() === 'optgroup') this.popNode();
        this.insertElement('optgroup', token.attributes, true);
        return null;
      }
      if (tag === 'hr') {
        if (this.currentTag() === 'option') this.popNode();
        if (this.currentTag() === 'optgroup') this.popNode();
        this.insertElement('hr', token.attributes, false);
        return null;
      }
      if (tag === 'select') {
        this.error('巢狀 <select> 視為 </select>', token);
        return this.handleInSelect({
          type: 'endTag', tag: 'select', attributes: [],
          selfClosing: false, line: token.line, col: token.col
        });
      }
      if (tag === 'input' || tag === 'keygen' || tag === 'textarea') {
        this.error('<' + tag + '> 不能放在 <select> 內，關閉 select', token);
        this.popUntilTag('select');
        return 'reprocess';
      }
      if (tag === 'script' || tag === 'template') {
        return this.handleInBody(token);
      }
      if (tag === 'table' || TABLE_STRUCTURE_ELEMENTS.has(tag)) {
        this.error('表格內容不能放在 <select> 內，關閉 select', token);
        this.popUntilTag('select');
        return 'reprocess';
      }
      this.error('<select> 內的 <' + tag + '> 已忽略', token);
      return null;
    }
    if (token.type === 'endTag') {
      var etag = token.tag;
      if (etag === 'optgroup') {
        // 目前是 option 且其父為 optgroup：先關 option。
        var stack = this.stack;
        if (this.currentTag() === 'option' && stack.length >= 2 &&
            tagOf(stack[stack.length - 2]) === 'optgroup') {
          this.popNode();
        }
        if (this.currentTag() === 'optgroup') this.popNode();
        else this.error('多餘的結束標籤 </optgroup>，已忽略', token);
        return null;
      }
      if (etag === 'option') {
        if (this.currentTag() === 'option') this.popNode();
        else this.error('多餘的結束標籤 </option>，已忽略', token);
        return null;
      }
      if (etag === 'select') {
        if (this.hasInSelectScope('select')) this.popUntilTag('select');
        else this.error('多餘的結束標籤 </select>，已忽略', token);
        return null;
      }
      if (etag === 'template') {
        this.endTemplate(token);
        return null;
      }
      if (TABLE_STRUCTURE_ELEMENTS.has(etag) || etag === 'table') {
        if (this.hasInTableScope(etag)) {
          this.popUntilTag('select');
          return 'reprocess';
        }
        this.error('多餘的結束標籤 </' + etag + '>，已忽略', token);
        return null;
      }
      this.error('<select> 內的多餘結束標籤 </' + etag + '>，已忽略', token);
      return null;
    }
    return null;
  };

  /* ---------- inTable（含 colgroup 上下文） ---------- */

  Parser.prototype.handleInTable = function (token) {
    var ct = this.currentTag();

    if (ct === 'colgroup') {
      if (token.type === 'text') {
        var parts = splitLeadingWhitespace(token.data);
        if (parts[0]) this.insertText(parts[0]);
        if (parts[1] === '') return null;
        this.popNode();
        return this.processToken({
          type: 'text', data: parts[1], line: token.line, col: token.col
        });
      }
      if (token.type === 'startTag' && token.tag === 'html') {
        this.ensureHtml(token.attributes);
        return null;
      }
      if (token.type === 'startTag' && token.tag === 'col') {
        this.insertElement('col', token.attributes, false);
        return null;
      }
      if (token.type === 'startTag' && token.tag === 'template') {
        this.insertTemplate(token);
        return null;
      }
      if (token.type === 'endTag' && token.tag === 'colgroup') {
        this.popNode();
        return null;
      }
      if (token.type === 'endTag' && token.tag === 'col') {
        this.error('多餘的結束標籤 </col>，已忽略', token);
        return null;
      }
      if (token.type === 'endTag' && token.tag === 'template') {
        this.endTemplate(token);
        return null;
      }
      // 其他一切：關閉 colgroup 後重新處理。
      this.popNode();
      return 'reprocess';
    }

    if (token.type === 'text') {
      if (isAllWhitespace(token.data)) {
        this.insertText(token.data);
      } else {
        // 非空白文字 foster parenting 到 table 之前。
        this.fosterParenting = true;
        this.reconstructAfe();
        this.insertText(token.data);
        this.fosterParenting = false;
        this.framesetOk = false;
      }
      return null;
    }

    if (token.type === 'startTag') {
      var tag = token.tag;
      if (tag === 'caption' || tag === 'colgroup' ||
          TABLE_SECTION_ELEMENTS.has(tag) || tag === 'tr' ||
          TABLE_CELL_ELEMENTS.has(tag) || tag === 'col') {
        return this.handleTableStructureStart(token);
      }
      if (tag === 'table') {
        this.error('表格內巢狀 <table>：先關閉外層表格', token);
        this.popUntilTag('table');
        return 'reprocess';
      }
      if (tag === 'style' || tag === 'script' || tag === 'template') {
        return this.handleInBody(token);
      }
      if (tag === 'input') {
        var type = '';
        for (var i = 0; i < token.attributes.length; i++) {
          if (token.attributes[i].name === 'type') {
            type = lower(token.attributes[i].value);
          }
        }
        if (type === 'hidden') {
          this.insertElement('input', token.attributes, false);
          return null;
        }
        this.fosterParenting = true;
        var result = this.handleInBody(token);
        this.fosterParenting = false;
        return result;
      }
      if (tag === 'form') {
        if (this.formPointer || this.templateStack.length) {
          this.error('巢狀 <form> 已忽略', token);
          return null;
        }
        var form = this.insertElement('form', token.attributes, false);
        this.formPointer = form;
        return null;
      }
      if (tag === 'html') {
        this.ensureHtml(token.attributes);
        return null;
      }
      // 其他起始標籤：一律 foster parenting。
      this.error('<' + tag + '> 不能直接放在表格內，已移到表格之前', token);
      this.fosterParenting = true;
      var r = this.handleInBody(token);
      this.fosterParenting = false;
      return r;
    }

    if (token.type === 'endTag') {
      var etag = token.tag;
      if (etag === 'table' || TABLE_STRUCTURE_ELEMENTS.has(etag)) {
        return this.handleTableStructureEnd(token);
      }
      if (etag === 'body' || etag === 'caption' || etag === 'col' ||
          etag === 'colgroup' || etag === 'frame' || etag === 'head' ||
          etag === 'html' || etag === 'tbody' || etag === 'td' ||
          etag === 'tfoot' || etag === 'th' || etag === 'thead' ||
          etag === 'tr') {
        this.error('表格內的多餘結束標籤 </' + etag + '>，已忽略', token);
        return null;
      }
      if (etag === 'template') {
        this.endTemplate(token);
        return null;
      }
      // 其他結束標籤：foster 上下文下交給 inBody。
      this.fosterParenting = true;
      var er = this.handleInBody(token);
      this.fosterParenting = false;
      return er;
    }
    return null;
  };

  // 表格結構起始標籤（caption/colgroup/col/section/tr/td/th）。
  // 前提：已有 table 在 scope 內（或 fragment 表格上下文）。
  Parser.prototype.handleTableStructureStart = function (token) {
    var tag = token.tag;
    // 先關閉開啟中的 caption / cell（結構標籤不能巢在它們裡面，
    // 除非中間隔著巢狀 table——openCell 已處理該情況）。
    if (tag !== 'caption') this.closeCaption(token);
    this.closeCell(token);

    if (tag === 'caption') {
      this.clearStackBackTo(['table', 'template', 'html']);
      this.pushAfeMarker();
      this.insertElement('caption', token.attributes, true);
      this.framesetOk = false;
      return null;
    }
    if (tag === 'colgroup') {
      this.clearStackBackTo(['table', 'template', 'html']);
      this.insertElement('colgroup', token.attributes, true);
      return null;
    }
    if (tag === 'col') {
      this.clearStackBackTo(['table', 'template', 'html']);
      this.insertElement('colgroup', [], true);
      return 'reprocess';
    }
    if (TABLE_SECTION_ELEMENTS.has(tag)) {
      this.clearStackBackTo(['table', 'template', 'html']);
      this.insertElement(tag, token.attributes, true);
      return null;
    }
    if (tag === 'tr') {
      this.clearStackBackTo(
        ['table', 'tbody', 'thead', 'tfoot', 'template', 'html']);
      if (this.currentTag() === 'table') {
        this.insertElement('tbody', [], true);
      }
      this.insertElement('tr', token.attributes, true);
      return null;
    }
    if (TABLE_CELL_ELEMENTS.has(tag)) {
      this.clearStackBackTo(
        ['tr', 'table', 'tbody', 'thead', 'tfoot', 'template', 'html']);
      if (this.currentTag() === 'table') {
        this.insertElement('tbody', [], true);
        this.insertElement('tr', [], true);
      } else if (TABLE_SECTION_ELEMENTS.has(this.currentTag())) {
        this.insertElement('tr', [], true);
      }
      this.insertElement(tag, token.attributes, true);
      this.pushAfeMarker();
      this.framesetOk = false;
      return null;
    }
    return null;
  };

  Parser.prototype.handleTableStructureEnd = function (token) {
    var tag = token.tag;
    if (tag === 'table') {
      if (!this.hasInTableScope('table')) {
        this.error('多餘的結束標籤 </table>，已忽略', token);
        return null;
      }
      this.popUntilTag('table');
      return null;
    }
    if (tag === 'caption') {
      if (!this.closeCaption(token)) {
        this.error('多餘的結束標籤 </caption>，已忽略', token);
      }
      return null;
    }
    if (tag === 'colgroup') {
      if (this.currentTag() === 'colgroup') this.popNode();
      else this.error('多餘的結束標籤 </colgroup>，已忽略', token);
      return null;
    }
    if (TABLE_CELL_ELEMENTS.has(tag)) {
      if (!this.hasInTableScope(tag)) {
        this.error('多餘的結束標籤 </' + tag + '>，已忽略', token);
        return null;
      }
      this.generateImpliedEndTags(null);
      this.popUntilTag(tag);
      this.clearAfeToMarker();
      return null;
    }
    if (tag === 'tr' || TABLE_SECTION_ELEMENTS.has(tag)) {
      if (!this.hasInTableScope(tag)) {
        this.error('多餘的結束標籤 </' + tag + '>，已忽略', token);
        return null;
      }
      this.closeCell(token);
      this.clearStackBackTo(
        ['table', 'tbody', 'thead', 'tfoot', 'tr', 'template', 'html']);
      if (this.currentTag() === tag) this.popNode();
      else this.popUntilTag(tag);
      return null;
    }
    this.error('多餘的結束標籤 </' + tag + '>，已忽略', token);
    return null;
  };

  /* ---------- inBody ---------- */

  Parser.prototype.handleInBody = function (token) {
    if (token.type === 'text') {
      this.reconstructAfe();
      this.insertText(token.data);
      if (!isAllWhitespace(token.data)) this.framesetOk = false;
      return null;
    }
    if (token.type === 'startTag') return this.handleInBodyStart(token);
    if (token.type === 'endTag') return this.handleInBodyEnd(token);
    return null;
  };

  Parser.prototype.handleInBodyStart = function (token) {
    var tag = token.tag;
    var attrs = token.attributes;

    switch (tag) {
      case 'html':
        if (!this.fragment) this.ensureHtml(attrs);
        return null;

      case 'head':
        this.error('body 中的 <head> 已忽略', token);
        return null;

      case 'body':
        if (this.fragment) return null;
        if (this.bodyPointer) {
          this.framesetOk = false;
          applyAttributes(this.bodyPointer, attrs, true);
        }
        return null;

      case 'frameset':
        if (this.fragment) {
          this.insertElement('frameset', attrs, true);
          return null;
        }
        if (!this.framesetOk) {
          this.error('已有 body 內容，<frameset> 已忽略', token);
          return null;
        }
        // 以 frameset 取代 body（body 尚為空）。
        if (this.bodyPointer) removeFromParent(this.bodyPointer);
        var fs = this.createElement('frameset', attrs);
        appendChildTo(this.htmlPointer, fs);
        this.bodyPointer = fs;
        this.stack.length = 0;
        this.stack.push(this.htmlPointer);
        this.stack.push(fs);
        return null;

      case 'frame':
        this.insertElement('frame', attrs, false);
        return null;

      /* head 元素出現在 body：插入目前位置 */
      case 'base':
      case 'basefont':
      case 'bgsound':
      case 'link':
      case 'meta':
        this.insertElement(tag, attrs, false);
        return null;

      case 'title':
      case 'style':
      case 'script':
      case 'noscript':
      case 'noframes':
      case 'noembed':
        this.insertElement(tag, attrs, true);
        return null;

      case 'template':
        this.insertTemplate(token);
        return null;

      /* 表格結構 */
      case 'caption':
      case 'colgroup':
      case 'col':
      case 'tbody':
      case 'thead':
      case 'tfoot':
      case 'tr':
      case 'td':
      case 'th':
        if (!this.hasTableInScope() && !this.templateStack.length) {
          this.error('表格外的 <' + tag + '> 已忽略', token);
          return null;
        }
        return this.handleTableStructureStart(token);

      case 'table':
        this.closePIfInButtonScope(token);
        this.insertElement('table', attrs, true);
        this.framesetOk = false;
        return null;

      case 'form':
        if (this.formPointer && !this.templateStack.length) {
          this.error('巢狀 <form> 已忽略', token);
          return null;
        }
        this.closePIfInButtonScope(token);
        var form = this.insertElement('form', attrs, true);
        if (!this.templateStack.length) this.formPointer = form;
        return null;

      case 'hr':
        this.closePIfInButtonScope(token);
        this.insertElement('hr', attrs, false);
        this.framesetOk = false;
        return null;

      case 'br':
        this.reconstructAfe();
        this.insertElement('br', attrs, false);
        this.framesetOk = false;
        return null;

      case 'image':
        // 歷史遺留：<image> 視為 <img>。
        this.error('<image> 視為 <img>', token);
        this.reconstructAfe();
        this.insertElement('img', attrs, false);
        this.framesetOk = false;
        return null;

      case 'img':
      case 'area':
      case 'embed':
      case 'wbr':
      case 'keygen':
        this.reconstructAfe();
        this.insertElement(tag, attrs, false);
        this.framesetOk = false;
        return null;

      case 'input':
        this.reconstructAfe();
        this.insertElement('input', attrs, false);
        var inputType = '';
        for (var i = 0; i < attrs.length; i++) {
          if (attrs[i].name === 'type') inputType = lower(attrs[i].value);
        }
        if (inputType !== 'hidden') this.framesetOk = false;
        return null;

      case 'param':
      case 'source':
      case 'track':
        this.insertElement(tag, attrs, false);
        return null;

      case 'isindex':
        return this.expandIsindex(token);

      case 'textarea':
        this.insertElement('textarea', attrs, true);
        this.ignoreNewline = true;
        this.framesetOk = false;
        return null;

      case 'xmp':
        this.closePIfInButtonScope(token);
        this.reconstructAfe();
        this.framesetOk = false;
        this.insertElement('xmp', attrs, true);
        return null;

      case 'iframe':
        this.framesetOk = false;
        this.insertElement('iframe', attrs, true);
        return null;

      case 'plaintext':
        this.closePIfInButtonScope(token);
        this.insertElement('plaintext', attrs, true);
        return null;

      case 'select':
        this.reconstructAfe();
        this.insertElement('select', attrs, true);
        this.framesetOk = false;
        return null;

      case 'option':
        if (this.currentTag() === 'option') this.popNode();
        this.reconstructAfe();
        this.insertElement('option', attrs, true);
        return null;

      case 'optgroup':
        if (this.currentTag() === 'option') this.popNode();
        if (this.currentTag() === 'optgroup') this.popNode();
        this.reconstructAfe();
        this.insertElement('optgroup', attrs, true);
        return null;

      case 'button':
        if (this.hasInScope('button', SCOPE_DEFAULT)) {
          this.error('巢狀 <button>：先關閉前一個', token);
          this.generateImpliedEndTags(null);
          this.popUntilTag('button');
        }
        this.reconstructAfe();
        this.insertElement('button', attrs, true);
        this.framesetOk = false;
        return null;

      case 'a': {
        var existingA = this.lastAfeAfterMarker('a');
        if (existingA) {
          this.error('巢狀 <a>：先關閉前一個', token);
          this.adoptionAgency('a', token);
          this.removeFromAfe(existingA);
          this.removeFromStack(existingA);
        }
        this.reconstructAfe();
        var aEl = this.insertElement('a', attrs, true);
        this.pushAfe(aEl);
        return null;
      }

      case 'nobr':
        this.reconstructAfe();
        if (this.hasInScope('nobr', SCOPE_BUTTON)) {
          this.error('巢狀 <nobr>：先關閉前一個', token);
          this.adoptionAgency('nobr', token);
          this.reconstructAfe();
        }
        var nobrEl = this.insertElement('nobr', attrs, true);
        this.pushAfe(nobrEl);
        return null;

      case 'applet':
      case 'marquee':
      case 'object':
        this.reconstructAfe();
        this.insertElement(tag, attrs, true);
        this.pushAfeMarker();
        this.framesetOk = false;
        return null;

      case 'pre':
      case 'listing':
        this.closePIfInButtonScope(token);
        this.insertElement(tag, attrs, true);
        this.ignoreNewline = true;
        this.framesetOk = false;
        return null;

      case 'li':
        this.framesetOk = false;
        this.closeListItem(['li'], token);
        this.closePIfInButtonScope(token);
        this.insertElement('li', attrs, true);
        return null;

      case 'dd':
      case 'dt':
        this.framesetOk = false;
        this.closeListItem(['dd', 'dt'], token);
        this.closePIfInButtonScope(token);
        this.insertElement(tag, attrs, true);
        return null;

      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        this.closePIfInButtonScope(token);
        if (HEADING_ELEMENTS.has(this.currentTag())) {
          this.error('標題元素巢狀：先關閉前一個標題', token);
          this.popNode();
        }
        this.insertElement(tag, attrs, true);
        return null;

      case 'address':
      case 'article':
      case 'aside':
      case 'blockquote':
      case 'center':
      case 'details':
      case 'dialog':
      case 'dir':
      case 'div':
      case 'dl':
      case 'fieldset':
      case 'figcaption':
      case 'figure':
      case 'footer':
      case 'header':
      case 'hgroup':
      case 'main':
      case 'menu':
      case 'nav':
      case 'ol':
      case 'p':
      case 'search':
      case 'section':
      case 'summary':
      case 'ul':
        this.closePIfInButtonScope(token);
        this.insertElement(tag, attrs, true);
        return null;

      case 'rb':
      case 'rtc':
        if (this.hasInScope('ruby', SCOPE_DEFAULT)) {
          this.generateImpliedEndTags(null);
        }
        this.insertElement(tag, attrs, true);
        return null;

      case 'rp':
      case 'rt':
        if (this.hasInScope('ruby', SCOPE_DEFAULT)) {
          this.generateImpliedEndTags('rtc');
        }
        this.insertElement(tag, attrs, true);
        return null;

      case 'math':
      case 'svg':
        this.reconstructAfe();
        if (token.selfClosing) {
          this.insertElement(tag, attrs, false);
        } else {
          this.insertElement(tag, attrs, true);
        }
        return null;

      default:
        break;
    }

    if (FORMATTING_ELEMENTS.has(tag)) {
      this.reconstructAfe();
      var fmtEl = this.insertElement(tag, attrs, true);
      this.pushAfe(fmtEl);
      return null;
    }
    if (VOID_ELEMENTS.has(tag)) {
      this.reconstructAfe();
      this.insertElement(tag, attrs, false);
      return null;
    }
    if (token.selfClosing && FOREIGN_SELF_CLOSING.has(tag)) {
      this.reconstructAfe();
      this.insertElement(tag, attrs, false);
      return null;
    }
    if (token.selfClosing) {
      this.error('非空元素的自閉合斜線已忽略：<' + tag + '/>', token);
    }
    // 一般元素（含未知/自訂元素）：重建 formatting 後插入。
    this.reconstructAfe();
    this.insertElement(tag, attrs, true);
    return null;
  };

  // li / dd / dt 的自動關閉：往下掃 stack，遇到同類就關閉，
  // 遇到特殊元素（address/div/p 除外）就停。
  Parser.prototype.closeListItem = function (tags, token) {
    var min = this.minStackDepth();
    for (var i = this.stack.length - 1; i >= min; i--) {
      var node = this.stack[i];
      var t = tagOf(node);
      if (tags.indexOf(t) !== -1) {
        this.generateImpliedEndTags(t);
        this.popUntilElement(node);
        return;
      }
      if (SPECIAL_ELEMENTS.has(t) &&
          t !== 'address' && t !== 'div' && t !== 'p') {
        return;
      }
    }
  };

  // <isindex> 展開為 form + hr + label + input + hr（歷史規格）。
  Parser.prototype.expandIsindex = function (token) {
    this.error('<isindex> 已展開為表單', token);
    if (this.formPointer && !this.templateStack.length) return null;
    var attrs = token.attributes;
    var prompt = 'This is a searchable index. Enter search keywords: ';
    var action = null;
    var inputAttrs = [];
    for (var i = 0; i < attrs.length; i++) {
      var name = attrs[i].name;
      if (name === 'prompt') prompt = attrs[i].value;
      else if (name === 'action') action = attrs[i].value;
      else if (name !== 'name') inputAttrs.push(attrs[i]);
    }
    var formAttrs = action ? [{ name: 'action', value: action }] : [];
    var form = this.insertElement('form', formAttrs, true);
    if (!this.templateStack.length) this.formPointer = form;
    this.insertElement('hr', [], false);
    this.insertElement('label', [], true);
    this.insertText(prompt);
    var finalInputAttrs = [{ name: 'name', value: 'isindex' }]
      .concat(inputAttrs);
    this.insertElement('input', finalInputAttrs, false);
    this.popUntilTag('label');
    this.insertElement('hr', [], false);
    this.popUntilElement(form);
    if (this.formPointer === form) this.formPointer = null;
    return null;
  };

  Parser.prototype.handleInBodyEnd = function (token) {
    var tag = token.tag;

    switch (tag) {
      case 'body':
        if (this.fragment) {
          this.error('fragment 中的 </body> 已忽略', token);
          return null;
        }
        if (!this.hasInScope('body', SCOPE_DEFAULT)) {
          this.error('多餘的結束標籤 </body>，已忽略', token);
          return null;
        }
        if (this.stack.length > 2) {
          this.error('</body> 時仍有元素未關閉', token);
        }
        this.mode = 'afterBody';
        return null;

      case 'html':
        if (this.fragment) {
          this.error('fragment 中的 </html> 已忽略', token);
          return null;
        }
        if (!this.hasInScope('body', SCOPE_DEFAULT)) {
          this.error('多餘的結束標籤 </html>，已忽略', token);
          return null;
        }
        this.mode = 'afterBody';
        return 'reprocess';

      case 'template':
        this.endTemplate(token);
        return null;

      case 'table':
      case 'caption':
      case 'colgroup':
      case 'tbody':
      case 'thead':
      case 'tfoot':
      case 'tr':
      case 'td':
      case 'th':
        if (!this.hasTableInScope() && !this.templateStack.length &&
            tag !== 'table') {
          this.error('多餘的結束標籤 </' + tag + '>，已忽略', token);
          return null;
        }
        return this.handleTableStructureEnd(token);

      case 'form': {
        if (!this.templateStack.length) {
          var node = this.formPointer;
          this.formPointer = null;
          if (!node || !this.hasElementInScope(node, SCOPE_DEFAULT)) {
            this.error('多餘的結束標籤 </form>，已忽略', token);
            return null;
          }
          this.generateImpliedEndTags(null);
          if (this.currentNode() === node) {
            this.popNode();
          } else {
            this.error('</form> 時 form 不是目前節點', token);
            this.removeFromStack(node);
          }
          return null;
        }
        if (!this.hasInScope('form', SCOPE_DEFAULT)) {
          this.error('多餘的結束標籤 </form>，已忽略', token);
          return null;
        }
        this.generateImpliedEndTags(null);
        this.popUntilTag('form');
        return null;
      }

      case 'p':
        if (!this.hasInButtonScope('p')) {
          // 標準：無 p 時插入空 p 再關閉。
          this.error('多餘的結束標籤 </p>：插入空 <p>', token);
          this.insertElement('p', [], true);
        }
        this.closePElement(token);
        return null;

      case 'br':
        this.error('</br> 視為 <br>', token);
        return this.handleInBodyStart({
          type: 'startTag', tag: 'br', attributes: token.attributes,
          selfClosing: false, line: token.line, col: token.col
        });

      case 'li':
        if (this.hasInListItemScope('li')) {
          this.generateImpliedEndTags('li');
          this.popUntilTag('li');
        } else {
          this.error('多餘的結束標籤 </li>，已忽略', token);
        }
        return null;

      case 'dd':
      case 'dt':
        if (this.hasInScope(tag, SCOPE_DEFAULT)) {
          this.generateImpliedEndTags(tag);
          this.popUntilTag(tag);
        } else {
          this.error('多餘的結束標籤 </' + tag + '>，已忽略', token);
        }
        return null;

      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        if (this.hasInScope(
            ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'], SCOPE_DEFAULT)) {
          this.generateImpliedEndTags(null);
          if (this.currentTag() !== tag) {
            this.error('標題結束標籤 </' + tag + '> 不匹配', token);
          }
          this.popUntilAnyTag(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
        } else {
          this.error('多餘的結束標籤 </' + tag + '>，已忽略', token);
        }
        return null;

      case 'button':
        if (this.hasInScope('button', SCOPE_DEFAULT)) {
          this.generateImpliedEndTags(null);
          this.popUntilTag('button');
        } else {
          this.error('多餘的結束標籤 </button>，已忽略', token);
        }
        return null;

      case 'select':
        if (this.hasInSelectScope('select')) {
          this.popUntilTag('select');
        } else {
          this.error('多餘的結束標籤 </select>，已忽略', token);
        }
        return null;

      case 'option':
        if (this.currentTag() === 'option') this.popNode();
        else this.error('多餘的結束標籤 </option>，已忽略', token);
        return null;

      case 'optgroup': {
        var stack = this.stack;
        if (this.currentTag() === 'option' && stack.length >= 2 &&
            tagOf(stack[stack.length - 2]) === 'optgroup') {
          this.popNode();
        }
        if (this.currentTag() === 'optgroup') this.popNode();
        else this.error('多餘的結束標籤 </optgroup>，已忽略', token);
        return null;
      }

      case 'applet':
      case 'marquee':
      case 'object':
        if (!this.hasInScope(tag, SCOPE_DEFAULT)) {
          this.error('多餘的結束標籤 </' + tag + '>，已忽略', token);
          return null;
        }
        this.generateImpliedEndTags(null);
        this.popUntilTag(tag);
        this.clearAfeToMarker();
        return null;

      case 'address':
      case 'article':
      case 'aside':
      case 'blockquote':
      case 'center':
      case 'details':
      case 'dialog':
      case 'dir':
      case 'div':
      case 'dl':
      case 'fieldset':
      case 'figcaption':
      case 'figure':
      case 'footer':
      case 'header':
      case 'hgroup':
      case 'listing':
      case 'main':
      case 'menu':
      case 'nav':
      case 'ol':
      case 'pre':
      case 'search':
      case 'section':
      case 'summary':
      case 'ul':
        this.blockEndTag(tag, token);
        return null;

      case 'head':
        this.error('body 中的 </head> 已忽略', token);
        return null;

      case 'frameset':
        if (this.currentTag() === 'frameset') {
          this.popNode();
        } else if (this.stackIndexOfTag('frameset') !== -1 &&
                   this.currentTag() !== 'html') {
          this.popUntilTag('frameset');
        } else {
          this.error('多餘的結束標籤 </frameset>，已忽略', token);
        }
        return null;

      default:
        break;
    }

    if (FORMATTING_ELEMENTS.has(tag)) {
      this.adoptionAgency(tag, token);
      return null;
    }
    // 其他結束標籤（含未知元素）：通用演算法。
    this.genericEndTag(tag, token);
    return null;
  };

  /* ---------- parse / parseFragment 入口 ---------- */

  Parser.prototype.finishDocument = function (tokenizerErrors) {
    var html = this.ensureHtml(null);
    this.ensureHead(null);
    // frameset 文件沒有 body；其餘保證 body 存在。
    if (!this.bodyPointer || tagOf(this.bodyPointer) === 'frameset') {
      if (!findChildElement(html, 'frameset')) this.ensureBody(null);
    }
    this.stack.length = 0;
    this.afe.length = 0;

    var doctype = this.doc._doctype || null;
    if (!doctype && this.doc.doctype &&
        typeof this.doc.doctype === 'object') {
      doctype = this.doc.doctype;
    }
    var quirks = computeQuirks(doctype);
    try {
      this.doc.compatMode = quirks === 'quirks' ? 'BackCompat' : 'CSS1Compat';
    } catch (e) { /* 唯讀時忽略 */ }
    this.doc._quirksMode = quirks;

    // doc.title：第一個 <title> 的文字（空白正規化）。
    var titleEl = getElementsByTagName(this.doc, 'title')[0] || null;
    var titleText = titleEl
      ? trimWs(collapseWs(textContentOf(titleEl))) : '';
    // 只在真的有 <title> 時才寫 doc.title：某些 DOM 實作的
    // title setter 會在無 title 時自動建立空 <title> 元素。
    if (titleEl) {
      try { this.doc.title = titleText; } catch (e) { /* 唯讀時忽略 */ }
    }
    this.doc._title = titleText;

    var allErrors = (tokenizerErrors || []).concat(this.errors);
    this.doc._parseErrors = allErrors;
    this.doc._tokenizerErrors = tokenizerErrors || [];
    return this.doc;
  };

  function parse(src) {
    var result = tokenizeInternal(src);
    var parser = new Parser({ fragment: false });
    parser.process(result.tokens);
    return parser.finishDocument(result.errors);
  }

  function parseFragment(src, contextTag) {
    var context = contextTag ? lower(contextTag) : 'div';
    var dom = getDom();
    var doc = dom.createDocument();
    var parser = new Parser({
      fragment: true, contextTag: context, doc: doc
    });
    parser.mode = 'inBody';
    parser.protectBottom = true;

    var root = parser.createElement(context, []);
    parser.fragmentRoot = root;
    parser.stack.push(root);
    if (context === 'template') {
      parser.templateContent(root);
      parser.templateStack.push(root);
      parser.pushAfeMarker();
    }
    if (context === 'form') parser.formPointer = root;
    // 表格/select 上下文：根元素本身即上下文，結構標籤由
    // handleInTable / handleInSelect / handleTableStructure 處理。
    // title/textarea/script/style/plaintext：tokenizer 初始狀態
    // 讓內容以 RCDATA/rawtext 讀入。

    var result = tokenizeInternal(src, { initialTag: context });
    parser.process(result.tokens);
    parser.stack.length = 0;

    var container = context === 'template'
      ? parser.templateContent(root) : root;
    var nodes = childrenOf(container);
    for (var i = 0; i < nodes.length; i++) {
      removeFromParent(nodes[i]);
    }
    nodes._parseErrors = result.errors.concat(parser.errors);
    return nodes;
  }

  /* ================================================================
   * 八、Serializer
   * ================================================================ */

  function serializeAttributes(el) {
    var out = '';
    var attrs = el.attributes || [];
    for (var i = 0; i < attrs.length; i++) {
      var name = lower(attrs[i].name);
      var value = attrs[i].value == null ? '' : String(attrs[i].value);
      if (BOOLEAN_ATTRIBUTES.has(name) &&
          (value === '' || lower(value) === name)) {
        out += ' ' + name;
      } else {
        out += ' ' + name + '="' + escapeAttr(value) + '"';
      }
    }
    return out;
  }

  function serializeDoctype(doctype) {
    if (!doctype) return '';
    var out = '<!DOCTYPE ' + (doctype.name || 'html');
    if (doctype.publicId != null) {
      out += ' PUBLIC "' + doctype.publicId + '"';
      if (doctype.systemId != null) {
        out += ' "' + doctype.systemId + '"';
      }
    } else if (doctype.systemId != null) {
      out += ' SYSTEM "' + doctype.systemId + '"';
    }
    return out + '>';
  }

  // serialize(node[, options])
  // options.pretty：縮排輸出（區塊元素換行；含文字的混合內容不拆行，
  //   以免改變語意）。options.indent：縮排字串，預設兩個空白。
  function serialize(node, options) {
    options = options || {};
    if (!node) return '';
    if (Array.isArray(node)) {
      var parts = [];
      for (var i = 0; i < node.length; i++) {
        parts.push(serialize(node[i], options));
      }
      return parts.join(options.pretty ? '\n' : '');
    }
    if (options.pretty) return serializeNode(node, options, 0);
    return serializeIterative(node);
  }

  // 非 pretty 序列化：迭代式，避免深巢狀文件遞迴爆棧。
  function serializeIterative(root) {
    var out = '';
    // action: {node, rawText} 或 {raw: '字串'}
    var stack = [{ node: root, rawText: false }];
    while (stack.length) {
      var action = stack.pop();
      if (action.raw != null) {
        out += action.raw;
        continue;
      }
      var node = action.node;
      if (!node) continue;
      switch (node.nodeType) {
        case 9: {
          var kids = childrenOf(node);
          var hasDoctypeChild = false;
          for (var i = 0; i < kids.length; i++) {
            if (kids[i].nodeType === 10) hasDoctypeChild = true;
          }
          if (!hasDoctypeChild && (node._doctype || node.doctype)) {
            out += serializeDoctype(node._doctype || node.doctype);
          }
          for (var j = kids.length - 1; j >= 0; j--) {
            stack.push({ node: kids[j], rawText: false });
          }
          break;
        }
        case 10:
          out += serializeDoctype({
            name: node.name || 'html',
            publicId: node.publicId == null ? null : node.publicId,
            systemId: node.systemId == null ? null : node.systemId
          });
          break;
        case 11: {
          var fragKids = childrenOf(node);
          for (var k = fragKids.length - 1; k >= 0; k--) {
            stack.push({ node: fragKids[k], rawText: false });
          }
          break;
        }
        case 3:
        case 4:
          out += action.rawText
            ? textDataOf(node) : escapeText(textDataOf(node));
          break;
        case 8:
          out += '<!--' + textDataOf(node) + '-->';
          break;
        case 1: {
          var tag = tagOf(node);
          out += '<' + tag + serializeAttributes(node) + '>';
          if (VOID_ELEMENTS.has(tag) || tag === 'frame') break;
          stack.push({ raw: '</' + tag + '>' });
          var container = tag === 'template'
            ? (templateContentOf(node) || node) : node;
          var raw = SERIALIZE_RAW_ELEMENTS.has(tag);
          var elKids = childrenOf(container);
          for (var m = elKids.length - 1; m >= 0; m--) {
            stack.push({ node: elKids[m], rawText: raw });
          }
          break;
        }
        default:
          break;
      }
    }
    return out;
  }

  function serializeNode(node, options, depth) {
    if (!node) return '';
    var pretty = !!options.pretty;
    var indent = options.indent == null ? '  ' : String(options.indent);

    switch (node.nodeType) {
      case 9: { // Document
        var out = '';
        var hasDoctypeChild = false;
        var kids = childrenOf(node);
        for (var i = 0; i < kids.length; i++) {
          if (kids[i].nodeType === 10) hasDoctypeChild = true;
        }
        if (!hasDoctypeChild && (node._doctype || node.doctype)) {
          out += serializeDoctype(node._doctype || node.doctype);
          if (pretty) out += '\n';
        }
        for (var j = 0; j < kids.length; j++) {
          out += serializeNode(kids[j], options, depth);
          if (pretty && j < kids.length - 1) out += '\n';
        }
        return out;
      }
      case 10: // DocumentType 節點
        return serializeDoctype({
          name: node.name || 'html',
          publicId: node.publicId == null ? null : node.publicId,
          systemId: node.systemId == null ? null : node.systemId
        });
      case 11: { // DocumentFragment
        var fragOut = '';
        var fragKids = childrenOf(node);
        for (var k = 0; k < fragKids.length; k++) {
          fragOut += serializeNode(fragKids[k], options, depth);
          if (pretty && k < fragKids.length - 1) fragOut += '\n';
        }
        return fragOut;
      }
      case 3: // Text
      case 4: // CDATA
        return escapeText(textDataOf(node));
      case 8: // Comment
        return '<!--' + textDataOf(node) + '-->';
      case 1:
        return serializeElement(node, options, depth);
      default:
        return '';
    }
  }

  function serializeChildren(el, options, depth) {
    var tag = tagOf(el);
    var container = el;
    if (tag === 'template') {
      container = templateContentOf(el) || el;
    }
    var kids = childrenOf(container);
    var raw = SERIALIZE_RAW_ELEMENTS.has(tag);
    var out = '';
    for (var i = 0; i < kids.length; i++) {
      var kid = kids[i];
      if (raw && (kid.nodeType === 3 || kid.nodeType === 4)) {
        out += textDataOf(kid);
      } else {
        out += serializeNode(kid, options, depth);
      }
    }
    return out;
  }

  function serializeElement(el, options, depth) {
    var tag = tagOf(el);
    var open = '<' + tag + serializeAttributes(el) + '>';
    if (VOID_ELEMENTS.has(tag)) return open;
    if (tag === 'frame') return open;

    var pretty = !!options.pretty;
    var indent = options.indent == null ? '  ' : String(options.indent);
    var container = tag === 'template'
      ? (templateContentOf(el) || el) : el;
    var kids = childrenOf(container);

    if (!pretty || kids.length === 0 ||
        SERIALIZE_RAW_ELEMENTS.has(tag) || RCDATA_ELEMENTS.has(tag) ||
        tag === 'pre' || tag === 'textarea' || tag === 'listing') {
      return open + serializeChildren(el, options, depth + 1) +
        '</' + tag + '>';
    }
    // 混合內容（有非空白文字子節點）不拆行，避免引入空白。
    var hasText = false;
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].nodeType === 3 && !isAllWhitespace(textDataOf(kids[i]))) {
        hasText = true;
        break;
      }
    }
    if (hasText) {
      return open + serializeChildren(el, options, depth + 1) +
        '</' + tag + '>';
    }
    var inner = '';
    for (var j = 0; j < kids.length; j++) {
      if (kids[j].nodeType === 3 && isAllWhitespace(textDataOf(kids[j]))) {
        continue;
      }
      inner += '\n' + repeatStr(indent, depth + 1) +
        serializeNode(kids[j], options, depth + 1);
    }
    if (inner === '') return open + '</' + tag + '>';
    return open + inner + '\n' + repeatStr(indent, depth) +
      '</' + tag + '>';
  }

  function outerHTML(node) {
    return serialize(node);
  }

  function innerHTML(node) {
    if (!node) return '';
    if (node.nodeType === 1) {
      return serializeChildren(node, {}, 0);
    }
    return serialize(node);
  }

  /* ================================================================
   * 九、遍歷與查詢輔助
   * ================================================================ */

  // 深度優先遍歷（含 root 本身與 template content）。
  // visitor(node, depth) 回傳 false 時不進入該節點子樹。
  function walk(root, visitor) {
    if (!root) return;
    if (Array.isArray(root)) {
      for (var i = 0; i < root.length; i++) walk(root[i], visitor);
      return;
    }
    var stack = [{ node: root, depth: 0 }];
    while (stack.length) {
      var item = stack.pop();
      var node = item.node;
      if (visitor(node, item.depth) === false) continue;
      var kids = [];
      var tplKids = tagOf(node) === 'template'
        ? templateContentOf(node) : null;
      if (tplKids) {
        kids = childrenOf(tplKids);
      } else {
        kids = childrenOf(node);
      }
      for (var j = kids.length - 1; j >= 0; j--) {
        stack.push({ node: kids[j], depth: item.depth + 1 });
      }
    }
  }

  function getElementsByTagName(root, tag) {
    var wanted = lower(tag || '*');
    var out = [];
    walk(root, function (node) {
      if (node === root) return;
      if (node.nodeType !== 1) return;
      if (wanted === '*' || tagOf(node) === wanted) out.push(node);
    });
    return out;
  }

  function getElementsByClassName(root, className) {
    var wanted = String(className).split(/\s+/).filter(Boolean);
    var out = [];
    if (!wanted.length) return out;
    walk(root, function (node) {
      if (node === root || node.nodeType !== 1) return;
      var cls = getAttr(node, 'class');
      if (!cls) return;
      var have = cls.split(/\s+/);
      for (var i = 0; i < wanted.length; i++) {
        if (have.indexOf(wanted[i]) === -1) return;
      }
      out.push(node);
    });
    return out;
  }

  function getElementById(root, id) {
    var found = null;
    walk(root, function (node) {
      if (found) return false;
      if (node.nodeType === 1 && getAttr(node, 'id') === id) {
        found = node;
        return false;
      }
    });
    return found;
  }

  function findFirst(root, predicate) {
    var found = null;
    walk(root, function (node) {
      if (found) return false;
      if (predicate(node)) {
        found = node;
        return false;
      }
    });
    return found;
  }

  function findAll(root, predicate) {
    var out = [];
    walk(root, function (node) {
      if (predicate(node)) out.push(node);
    });
    return out;
  }

  /* ---------- 簡易 CSS 選擇器 ----------
   * 支援：tag、*、.class、#id、[attr]、[attr=value]、[attr~=value]、
   * [attr|=value]、[attr^=value]、[attr$=value]、[attr*=value]、
   * 後代（空白）、子代（>）、相鄰兄弟（+）、一般兄弟（~）、
   * 逗號群組、:first-child、:last-child、:nth-child(n|odd|even|an+b)、
   * :first-of-type、:last-of-type、:empty、:root、:not(簡單選擇器)。
   * 不支援 :has、偽元素、命名空間。
   */

  function parseSelectorGroup(selector) {
    var groups = [];
    var depth = 0;
    var current = '';
    var inQuote = null;
    for (var i = 0; i < selector.length; i++) {
      var ch = selector[i];
      if (inQuote) {
        current += ch;
        if (ch === inQuote) inQuote = null;
        continue;
      }
      if (ch === '"' || ch === "'") { inQuote = ch; current += ch; continue; }
      if (ch === '[' || ch === '(') depth++;
      if (ch === ']' || ch === ')') depth--;
      if (ch === ',' && depth === 0) {
        groups.push(current);
        current = '';
        continue;
      }
      current += ch;
    }
    if (trimWs(current)) groups.push(current);
    return groups.map(parseSelectorChain).filter(function (c) {
      return c.length > 0;
    });
  }

  // 把 "div > p.x + span" 解析成 [{compound, combinator}, ...]，
  // combinator 是與前一段的關係（第一段為 null）。
  function parseSelectorChain(selector) {
    var chain = [];
    var i = 0;
    var n = selector.length;
    var combinator = null;
    while (i < n) {
      while (i < n && isWhitespace(selector[i])) i++;
      if (i >= n) break;
      var ch = selector[i];
      if (ch === '>' || ch === '+' || ch === '~') {
        combinator = ch;
        i++;
        continue;
      }
      var start = i;
      var depth = 0;
      var inQuote = null;
      while (i < n) {
        var c = selector[i];
        if (inQuote) {
          if (c === inQuote) inQuote = null;
          i++;
          continue;
        }
        if (c === '"' || c === "'") { inQuote = c; i++; continue; }
        if (c === '[' || c === '(') depth++;
        if (c === ']' || c === ')') depth--;
        if (depth === 0 &&
            (isWhitespace(c) || c === '>' || c === '+' || c === '~')) {
          break;
        }
        i++;
      }
      var compoundText = selector.slice(start, i);
      if (compoundText) {
        chain.push({
          compound: parseCompoundSelector(compoundText),
          combinator: chain.length === 0 ? null : (combinator || ' ')
        });
        combinator = null;
      }
    }
    return chain;
  }

  function parseCompoundSelector(text) {
    var compound = {
      tag: null, id: null, classes: [], attrs: [], pseudos: []
    };
    var i = 0;
    var n = text.length;
    var tagMatch = /^(\*|[a-zA-Z][a-zA-Z0-9_-]*)/.exec(text);
    if (tagMatch) {
      compound.tag = lower(tagMatch[1]);
      i = tagMatch[1].length;
    }
    while (i < n) {
      var ch = text[i];
      if (ch === '.' || ch === '#') {
        var m = /^[a-zA-Z0-9_-]+/.exec(text.slice(i + 1));
        if (!m) break;
        if (ch === '.') compound.classes.push(m[0]);
        else compound.id = m[0];
        i += 1 + m[0].length;
      } else if (ch === '[') {
        var close = text.indexOf(']', i);
        if (close === -1) break;
        var inner = trimWs(text.slice(i + 1, close));
        var am = /^([a-zA-Z_][a-zA-Z0-9_-]*)\s*(?:(~=|\|=|\^=|\$=|\*=|=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?$/
          .exec(inner);
        if (am) {
          compound.attrs.push({
            name: lower(am[1]),
            op: am[2] || null,
            value: am[3] != null ? am[3]
              : (am[4] != null ? am[4] : (am[5] != null ? am[5] : ''))
          });
        }
        i = close + 1;
      } else if (ch === ':') {
        var pm = /^:([a-zA-Z-]+)(?:\(([^)]*)\))?/.exec(text.slice(i));
        if (!pm) break;
        compound.pseudos.push({
          name: lower(pm[1]),
          arg: pm[2] == null ? null : trimWs(pm[2])
        });
        i += pm[0].length;
      } else {
        i++;
      }
    }
    return compound;
  }

  function elementSiblings(el) {
    if (!el.parentNode) return [el];
    return childrenOf(el.parentNode).filter(function (n) {
      return n.nodeType === 1;
    });
  }

  function matchNth(index, arg) {
    // index 為 1-based。
    if (!arg) return false;
    var a = lower(arg).replace(/\s+/g, '');
    if (a === 'odd') return index % 2 === 1;
    if (a === 'even') return index % 2 === 0;
    var m = /^([+-]?\d*)n([+-]\d+)?$/.exec(a);
    if (m) {
      var coef = m[1] === '' || m[1] === '+' ? 1
        : (m[1] === '-' ? -1 : parseInt(m[1], 10));
      var offset = m[2] ? parseInt(m[2], 10) : 0;
      if (coef === 0) return index === offset;
      var diff = index - offset;
      return diff % coef === 0 && diff / coef >= 0;
    }
    var num = parseInt(a, 10);
    return !isNaN(num) && index === num;
  }

  function matchesCompound(el, compound) {
    if (!el || el.nodeType !== 1) return false;
    if (compound.tag && compound.tag !== '*' &&
        tagOf(el) !== compound.tag) {
      return false;
    }
    if (compound.id !== null && getAttr(el, 'id') !== compound.id) {
      return false;
    }
    if (compound.classes.length) {
      var have = (getAttr(el, 'class') || '').split(/\s+/);
      for (var i = 0; i < compound.classes.length; i++) {
        if (have.indexOf(compound.classes[i]) === -1) return false;
      }
    }
    for (var j = 0; j < compound.attrs.length; j++) {
      var cond = compound.attrs[j];
      var value = getAttr(el, cond.name);
      if (value === null) return false;
      if (!cond.op) continue;
      if (cond.op === '=' && value !== cond.value) return false;
      if (cond.op === '~=' &&
          value.split(/\s+/).indexOf(cond.value) === -1) return false;
      if (cond.op === '|=' &&
          value !== cond.value &&
          !startsWith(value, cond.value + '-')) return false;
      if (cond.op === '^=' &&
          (cond.value === '' || !startsWith(value, cond.value))) return false;
      if (cond.op === '$=' &&
          (cond.value === '' ||
           value.slice(value.length - cond.value.length) !== cond.value)) {
        return false;
      }
      if (cond.op === '*=' &&
          (cond.value === '' || value.indexOf(cond.value) === -1)) {
        return false;
      }
    }
    for (var k = 0; k < compound.pseudos.length; k++) {
      var pseudo = compound.pseudos[k];
      var sibs = elementSiblings(el);
      var index = sibs.indexOf(el) + 1;
      switch (pseudo.name) {
        case 'first-child':
          if (index !== 1) return false;
          break;
        case 'last-child':
          if (index !== sibs.length) return false;
          break;
        case 'nth-child':
          if (!matchNth(index, pseudo.arg)) return false;
          break;
        case 'nth-last-child':
          if (!matchNth(sibs.length - index + 1, pseudo.arg)) return false;
          break;
        case 'first-of-type': {
          var sameFirst = sibs.filter(function (s) {
            return tagOf(s) === tagOf(el);
          });
          if (sameFirst[0] !== el) return false;
          break;
        }
        case 'last-of-type': {
          var sameLast = sibs.filter(function (s) {
            return tagOf(s) === tagOf(el);
          });
          if (sameLast[sameLast.length - 1] !== el) return false;
          break;
        }
        case 'only-child':
          if (sibs.length !== 1) return false;
          break;
        case 'empty':
          if (childrenOf(el).length !== 0) return false;
          break;
        case 'root':
          if (tagOf(el) !== 'html') return false;
          break;
        case 'not':
          if (pseudo.arg &&
              matchesCompound(el, parseCompoundSelector(pseudo.arg))) {
            return false;
          }
          break;
        case 'checked':
          if (!hasAttr(el, 'checked') && !hasAttr(el, 'selected')) {
            return false;
          }
          break;
        case 'disabled':
          if (!hasAttr(el, 'disabled')) return false;
          break;
        case 'enabled':
          if (hasAttr(el, 'disabled')) return false;
          break;
        default:
          return false;
      }
    }
    return true;
  }

  function matchesChain(el, chain, index) {
    if (!matchesCompound(el, chain[index].compound)) return false;
    if (index === 0) return true;
    var combinator = chain[index].combinator || ' ';
    if (combinator === '>') {
      var parent = el.parentNode;
      return !!parent && parent.nodeType === 1 &&
        matchesChain(parent, chain, index - 1);
    }
    if (combinator === '+') {
      var sibs = elementSiblings(el);
      var pos = sibs.indexOf(el);
      return pos > 0 && matchesChain(sibs[pos - 1], chain, index - 1);
    }
    if (combinator === '~') {
      var allSibs = elementSiblings(el);
      var p = allSibs.indexOf(el);
      for (var i = p - 1; i >= 0; i--) {
        if (matchesChain(allSibs[i], chain, index - 1)) return true;
      }
      return false;
    }
    // 後代組合子：任一祖先符合即可。
    var ancestor = el.parentNode;
    while (ancestor) {
      if (ancestor.nodeType === 1 &&
          matchesChain(ancestor, chain, index - 1)) {
        return true;
      }
      ancestor = ancestor.parentNode;
    }
    return false;
  }

  function matchesSelector(el, selector) {
    var groups = parseSelectorGroup(String(selector));
    for (var i = 0; i < groups.length; i++) {
      var chain = groups[i];
      if (matchesChain(el, chain, chain.length - 1)) return true;
    }
    return false;
  }

  function querySelectorAll(root, selector) {
    var groups = parseSelectorGroup(String(selector));
    var out = [];
    walk(root, function (node) {
      if (node === root || node.nodeType !== 1) return;
      for (var i = 0; i < groups.length; i++) {
        var chain = groups[i];
        if (matchesChain(node, chain, chain.length - 1)) {
          out.push(node);
          break;
        }
      }
    });
    return out;
  }

  function querySelector(root, selector) {
    var all = querySelectorAll(root, selector);
    return all.length ? all[0] : null;
  }

  /* ================================================================
   * 十、診斷：dumpTree / validate
   * ================================================================ */

  // 把節點樹印成縮排文字（除錯/測試用）。
  function dumpTree(node, options) {
    options = options || {};
    var maxText = options.maxTextLength || 60;
    var lines = [];
    function describe(n) {
      switch (n.nodeType) {
        case 9: return '#document';
        case 10: return '<!DOCTYPE ' + (n.name || 'html') + '>';
        case 11: return '#document-fragment';
        case 3: {
          var data = textDataOf(n);
          var shown = data.length > maxText
            ? data.slice(0, maxText) + '…' : data;
          return '#text ' + JSON.stringify(shown);
        }
        case 8: return '#comment ' + JSON.stringify(textDataOf(n));
        case 1: {
          var out = '<' + tagOf(n) + serializeAttributes(n) + '>';
          return out;
        }
        default: return '#node(' + n.nodeType + ')';
      }
    }
    var roots = Array.isArray(node) ? node : (node ? [node] : []);
    var stack = [];
    for (var r = roots.length - 1; r >= 0; r--) {
      stack.push({ node: roots[r], depth: 0 });
    }
    while (stack.length) {
      var item = stack.pop();
      lines.push(repeatStr('  ', item.depth) + describe(item.node));
      var tpl = tagOf(item.node) === 'template'
        ? templateContentOf(item.node) : null;
      var kids = tpl ? childrenOf(tpl) : childrenOf(item.node);
      for (var i = kids.length - 1; i >= 0; i--) {
        stack.push({ node: kids[i], depth: item.depth + 1 });
      }
    }
    return lines.join('\n');
  }

  // 驗證 HTML 原始碼：回傳 {errors, warnings, doc}。
  // errors 來自 tokenizer + tree construction；warnings 是
  // 無障礙/最佳實務層級的提示（不影響解析結果）。
  function validate(src) {
    var result = tokenizeInternal(src);
    var parser = new Parser({ fragment: false });
    parser.process(result.tokens);
    var doc = parser.finishDocument(result.errors);
    var errors = doc._parseErrors.slice();
    var warnings = [];

    function warn(message) { warnings.push({ message: message }); }

    if (!parser.doctypeSeen) {
      warn('缺少 <!DOCTYPE html>，文件將以 quirks 模式呈現');
    }
    var html = doc.documentElement;
    if (html && !getAttr(html, 'lang')) {
      warn('<html> 缺少 lang 屬性');
    }
    var titles = getElementsByTagName(doc, 'title');
    if (!titles.length) warn('缺少 <title>');
    else if (!trimWs(textContentOf(titles[0]))) warn('<title> 是空的');
    if (titles.length > 1) warn('有多個 <title>');

    var seenIds = {};
    walk(doc, function (node) {
      if (node.nodeType !== 1) return;
      var tag = tagOf(node);
      if (DEPRECATED_ELEMENTS.has(tag)) {
        warn('使用已棄用的元素 <' + tag + '>');
      } else if (!KNOWN_ELEMENTS.has(tag) && tag.indexOf('-') === -1) {
        warn('未知元素 <' + tag + '>（自訂元素應含連字號）');
      }
      var id = getAttr(node, 'id');
      if (id) {
        if (seenIds[id]) warn('重複的 id "' + id + '"');
        seenIds[id] = true;
      }
      if (tag === 'img' && !hasAttr(node, 'alt')) {
        warn('<img> 缺少 alt 屬性');
      }
      if (tag === 'a' && hasAttr(node, 'href') &&
          lower(getAttr(node, 'href') || '') === 'javascript:void(0)') {
        warn('<a href="javascript:void(0)"> 建議改用 <button>');
      }
      if (tag === 'input') {
        var type = lower(getAttr(node, 'type') || 'text');
        if (type !== 'hidden' && type !== 'submit' && type !== 'button' &&
            !getAttr(node, 'aria-label') && !getAttr(node, 'id')) {
          warn('<input type="' + type + '"> 可能缺少對應的 <label>');
        }
      }
      if (tag === 'html' || tag === 'head' || tag === 'body') return;
      var style = getAttr(node, 'style');
      if (style && /expression\s*\(/i.test(style)) {
        warn('style 屬性含舊式 expression()');
      }
    });

    return { errors: errors, warnings: warnings, doc: doc };
  }

  /* ================================================================
   * 十一、對外 API
   * ================================================================ */

  B.html = {
    tokenize: tokenize,
    tokenizeWithErrors: tokenizeWithErrors,
    parse: parse,
    parseFragment: parseFragment,
    serialize: serialize,
    innerHTML: innerHTML,
    outerHTML: outerHTML,
    escapeText: escapeText,
    escapeAttr: escapeAttr,
    decodeEntities: decodeEntities,
    encodeEntities: encodeEntities,
    getElementsByTagName: getElementsByTagName,
    getElementsByClassName: getElementsByClassName,
    getElementById: getElementById,
    findFirst: findFirst,
    findAll: findAll,
    querySelector: querySelector,
    querySelectorAll: querySelectorAll,
    matchesSelector: matchesSelector,
    walk: walk,
    textContent: textContentOf,
    dumpTree: dumpTree,
    validate: validate,
    VOID_ELEMENTS: VOID_ELEMENTS,
    RAW_TEXT_ELEMENTS: RAW_TEXT_ELEMENTS,
    RCDATA_ELEMENTS: RCDATA_ELEMENTS,
    BLOCK_ELEMENTS: BLOCK_ELEMENTS,
    FORMATTING_ELEMENTS: FORMATTING_ELEMENTS,
    HEADING_ELEMENTS: HEADING_ELEMENTS,
    BOOLEAN_ATTRIBUTES: BOOLEAN_ATTRIBUTES,
    ENTITIES: ENTITIES,
    // 進階/內部（供同引擎其他模組與測試使用）：
    _Tokenizer: Tokenizer,
    _Parser: Parser,
    _computeQuirks: computeQuirks,
    _tagOf: tagOf
  };

  /* 限制說明（與 HTML 標準的已知差異）：
   * 1. Adoption agency 為簡化版：誤巢狀 formatting 元素以
   *    「關閉後重開 formatting 子集」處理，不搬移區塊子樹。
   *    例：<b>1<p>2</b>3 不會把 p 搬進 b。
   * 2. 無 foreign content（SVG/MathML）樹建構切換：svg/math 子元素
   *    以一般 HTML 規則解析，僅對常見圖形元素尊重自閉合斜線；
   *    CDATA 在 HTML 內容中視為 bogus comment（標準亦然）。
   * 3. 表格文字 foster parenting 以整段 token 為單位，
   *    不做標準的 pending-table-character 逐字元分類；
   *    混合空白/非空白的文字整段 foster。
   * 4. afterHead 的前導空白被忽略（標準會併入 body 開頭）。
   * 5. frameset 僅基本支援；frame 不做 frameset 模式的完整規則。
   * 6. noscript 採 scripting 關閉假設：內容照常解析為 DOM。
   * 7. fragment 解析以 context 元素為根保護底層不被自動關閉，
   *    foster 內容在表格 context 下留在表格開頭而非表格之前。
   * 8. plaintext / xmp / iframe 等 raw text 依標準讀到對應
   *    結束標籤（plaintext 讀到 EOF）。
   */
})();
