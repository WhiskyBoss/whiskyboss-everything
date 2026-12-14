/* WhiskyBoss Everything — browser-dom.js
 * 迷你瀏覽器引擎的 DOM 層（KOS.browser.dom）。
 *
 * 節點是 plain object：nodeType / nodeName / tagName（大寫）/ localName /
 * attributes（[{name, value}]）/ childNodes / parentNode / ownerDocument /
 * _listeners / _box（版面層寫入）/ _computed、_specified（CSS 層寫入）/
 * _styleDecls（[{property（kebab）, value, important}]）。
 * 方法與 getter 掛在共用原型上，因此節點本身只保留資料欄位，
 * 其他層（html / css / layout / paint）可以直接讀寫上述欄位。
 *
 * 純 script、無模組、無外部相依、ES2019；載入時不需要 document / window，
 * 可在 Node vm 中以 stub globalThis headless 載入。
 * innerHTML 與 querySelector 在執行期若 B.html / B.css 已載入則委派，
 * 否則使用本檔內建的 fallback（簡易 HTML 解析／序列化與選擇器引擎）。
 */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  var B = KOS.browser = KOS.browser || {};

  /* ================================================================
   * 一、常數與分類表
   * ================================================================ */

  var NODE_TYPE = {
    ELEMENT_NODE: 1,
    ATTRIBUTE_NODE: 2,
    TEXT_NODE: 3,
    CDATA_SECTION_NODE: 4,
    ENTITY_REFERENCE_NODE: 5,
    ENTITY_NODE: 6,
    PROCESSING_INSTRUCTION_NODE: 7,
    COMMENT_NODE: 8,
    DOCUMENT_NODE: 9,
    DOCUMENT_TYPE_NODE: 10,
    DOCUMENT_FRAGMENT_NODE: 11,
    NOTATION_NODE: 12
  };

  var DOCUMENT_POSITION = {
    DISCONNECTED: 1,
    PRECEDING: 2,
    FOLLOWING: 4,
    CONTAINS: 8,
    CONTAINED_BY: 16,
    IMPLEMENTATION_SPECIFIC: 32
  };

  var EVENT_PHASE = {
    NONE: 0,
    CAPTURING_PHASE: 1,
    AT_TARGET: 2,
    BUBBLING_PHASE: 3
  };

  // 空元素：序列化時不寫結束標籤，fallback parser 不會給它子節點。
  var VOID_ELEMENTS = [
    'area',
    'base',
    'br',
    'col',
    'embed',
    'hr',
    'img',
    'input',
    'link',
    'meta',
    'param',
    'source',
    'track',
    'wbr'
  ];

  // 布林屬性：存在即為 true，序列化時只寫屬性名。
  var BOOLEAN_ATTRIBUTES = [
    'allowfullscreen',
    'async',
    'autofocus',
    'autoplay',
    'checked',
    'controls',
    'default',
    'defer',
    'disabled',
    'formnovalidate',
    'hidden',
    'inert',
    'ismap',
    'itemscope',
    'loop',
    'multiple',
    'muted',
    'nomodule',
    'novalidate',
    'open',
    'playsinline',
    'readonly',
    'required',
    'reversed',
    'selected',
    'truespeed',
    'visible'
  ];

  // Raw text：內容不解析標籤、不解碼字元參照。
  var RAW_TEXT_ELEMENTS = [
    'script',
    'style',
    'iframe',
    'xmp',
    'noembed',
    'noframes'
  ];

  // RCDATA：內容不解析標籤，但解碼字元參照。
  var RCDATA_ELEMENTS = [
    'title',
    'textarea'
  ];

  // 區塊級元素：innerText 換行、預設 display 判斷會用到。
  var BLOCK_ELEMENTS = [
    'address',
    'article',
    'aside',
    'blockquote',
    'body',
    'center',
    'dd',
    'details',
    'dialog',
    'div',
    'dl',
    'dt',
    'fieldset',
    'figcaption',
    'figure',
    'footer',
    'form',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'header',
    'hgroup',
    'hr',
    'html',
    'li',
    'main',
    'menu',
    'nav',
    'ol',
    'p',
    'pre',
    'section',
    'summary',
    'table',
    'ul'
  ];

  var HEADING_ELEMENTS = [
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6'
  ];

  // 表單相關元素。
  var FORM_CONTROL_ELEMENTS = [
    'button',
    'fieldset',
    'input',
    'label',
    'legend',
    'object',
    'output',
    'select',
    'textarea'
  ];

  var LABELABLE_ELEMENTS = [
    'button',
    'input',
    'meter',
    'output',
    'progress',
    'select',
    'textarea'
  ];

  // 預設可聚焦（tabIndex 預設 0）的元素。
  var FOCUSABLE_ELEMENTS = [
    'a',
    'area',
    'button',
    'details',
    'iframe',
    'input',
    'select',
    'summary',
    'textarea'
  ];

  // 已知 HTML 標籤與其建構子名稱（instanceof 判斷與 createElement 用）。
  var KNOWN_TAGS = [
    ['a', 'HTMLAnchorElement'],
    ['abbr', 'HTMLElement'],
    ['address', 'HTMLElement'],
    ['area', 'HTMLAreaElement'],
    ['article', 'HTMLElement'],
    ['aside', 'HTMLElement'],
    ['audio', 'HTMLAudioElement'],
    ['b', 'HTMLElement'],
    ['base', 'HTMLBaseElement'],
    ['bdi', 'HTMLElement'],
    ['bdo', 'HTMLElement'],
    ['blockquote', 'HTMLQuoteElement'],
    ['body', 'HTMLBodyElement'],
    ['br', 'HTMLBRElement'],
    ['button', 'HTMLButtonElement'],
    ['canvas', 'HTMLCanvasElement'],
    ['caption', 'HTMLTableCaptionElement'],
    ['cite', 'HTMLElement'],
    ['code', 'HTMLElement'],
    ['col', 'HTMLTableColElement'],
    ['colgroup', 'HTMLTableColElement'],
    ['data', 'HTMLDataElement'],
    ['datalist', 'HTMLDataListElement'],
    ['dd', 'HTMLElement'],
    ['del', 'HTMLModElement'],
    ['details', 'HTMLDetailsElement'],
    ['dfn', 'HTMLElement'],
    ['dialog', 'HTMLDialogElement'],
    ['div', 'HTMLDivElement'],
    ['dl', 'HTMLDListElement'],
    ['dt', 'HTMLElement'],
    ['em', 'HTMLElement'],
    ['embed', 'HTMLEmbedElement'],
    ['fieldset', 'HTMLFieldSetElement'],
    ['figcaption', 'HTMLElement'],
    ['figure', 'HTMLElement'],
    ['footer', 'HTMLElement'],
    ['form', 'HTMLFormElement'],
    ['h1', 'HTMLHeadingElement'],
    ['h2', 'HTMLHeadingElement'],
    ['h3', 'HTMLHeadingElement'],
    ['h4', 'HTMLHeadingElement'],
    ['h5', 'HTMLHeadingElement'],
    ['h6', 'HTMLHeadingElement'],
    ['head', 'HTMLHeadElement'],
    ['header', 'HTMLElement'],
    ['hgroup', 'HTMLElement'],
    ['hr', 'HTMLHRElement'],
    ['html', 'HTMLHtmlElement'],
    ['i', 'HTMLElement'],
    ['iframe', 'HTMLIFrameElement'],
    ['img', 'HTMLImageElement'],
    ['input', 'HTMLInputElement'],
    ['ins', 'HTMLModElement'],
    ['kbd', 'HTMLElement'],
    ['label', 'HTMLLabelElement'],
    ['legend', 'HTMLLegendElement'],
    ['li', 'HTMLLIElement'],
    ['link', 'HTMLLinkElement'],
    ['main', 'HTMLElement'],
    ['map', 'HTMLMapElement'],
    ['mark', 'HTMLElement'],
    ['menu', 'HTMLMenuElement'],
    ['meta', 'HTMLMetaElement'],
    ['meter', 'HTMLMeterElement'],
    ['nav', 'HTMLElement'],
    ['noscript', 'HTMLElement'],
    ['object', 'HTMLObjectElement'],
    ['ol', 'HTMLOListElement'],
    ['optgroup', 'HTMLOptGroupElement'],
    ['option', 'HTMLOptionElement'],
    ['output', 'HTMLOutputElement'],
    ['p', 'HTMLParagraphElement'],
    ['picture', 'HTMLPictureElement'],
    ['pre', 'HTMLPreElement'],
    ['progress', 'HTMLProgressElement'],
    ['q', 'HTMLQuoteElement'],
    ['rp', 'HTMLElement'],
    ['rt', 'HTMLElement'],
    ['ruby', 'HTMLElement'],
    ['s', 'HTMLElement'],
    ['samp', 'HTMLElement'],
    ['script', 'HTMLScriptElement'],
    ['search', 'HTMLElement'],
    ['section', 'HTMLElement'],
    ['select', 'HTMLSelectElement'],
    ['slot', 'HTMLSlotElement'],
    ['small', 'HTMLElement'],
    ['source', 'HTMLSourceElement'],
    ['span', 'HTMLSpanElement'],
    ['strong', 'HTMLElement'],
    ['style', 'HTMLStyleElement'],
    ['sub', 'HTMLElement'],
    ['summary', 'HTMLElement'],
    ['sup', 'HTMLElement'],
    ['table', 'HTMLTableElement'],
    ['tbody', 'HTMLTableSectionElement'],
    ['td', 'HTMLTableCellElement'],
    ['template', 'HTMLTemplateElement'],
    ['textarea', 'HTMLTextAreaElement'],
    ['tfoot', 'HTMLTableSectionElement'],
    ['th', 'HTMLTableCellElement'],
    ['thead', 'HTMLTableSectionElement'],
    ['time', 'HTMLTimeElement'],
    ['title', 'HTMLTitleElement'],
    ['tr', 'HTMLTableRowElement'],
    ['track', 'HTMLTrackElement'],
    ['u', 'HTMLElement'],
    ['ul', 'HTMLUListElement'],
    ['var', 'HTMLElement'],
    ['video', 'HTMLVideoElement'],
    ['wbr', 'HTMLElement']
  ];

  // UA 預設 display（getComputedStyle fallback 與 innerText 用）。
  var DEFAULT_DISPLAY = {
    address: 'block',
    article: 'block',
    aside: 'block',
    blockquote: 'block',
    body: 'block',
    center: 'block',
    dd: 'block',
    details: 'block',
    dialog: 'block',
    div: 'block',
    dl: 'block',
    dt: 'block',
    fieldset: 'block',
    figcaption: 'block',
    figure: 'block',
    footer: 'block',
    form: 'block',
    h1: 'block',
    h2: 'block',
    h3: 'block',
    h4: 'block',
    h5: 'block',
    h6: 'block',
    header: 'block',
    hgroup: 'block',
    hr: 'block',
    html: 'block',
    main: 'block',
    menu: 'block',
    nav: 'block',
    ol: 'block',
    p: 'block',
    pre: 'block',
    search: 'block',
    section: 'block',
    summary: 'block',
    ul: 'block',
    li: 'list-item',
    table: 'table',
    caption: 'table-caption',
    colgroup: 'table-column-group',
    col: 'table-column',
    thead: 'table-header-group',
    tbody: 'table-row-group',
    tfoot: 'table-footer-group',
    tr: 'table-row',
    td: 'table-cell',
    th: 'table-cell',
    head: 'none',
    title: 'none',
    meta: 'none',
    link: 'none',
    style: 'none',
    script: 'none',
    base: 'none',
    noscript: 'none',
    template: 'none',
    param: 'none',
    source: 'none',
    track: 'none',
    datalist: 'none',
    area: 'none',
    input: 'inline-block',
    button: 'inline-block',
    select: 'inline-block',
    textarea: 'inline-block',
    img: 'inline',
    iframe: 'inline',
    canvas: 'inline',
    video: 'inline',
    audio: 'inline',
    embed: 'inline',
    object: 'inline',
    progress: 'inline-block',
    meter: 'inline-block',
    output: 'inline',
    label: 'inline',
    legend: 'block',
    a: 'inline',
    span: 'inline',
    strong: 'inline',
    em: 'inline',
    small: 'inline',
    code: 'inline',
    kbd: 'inline',
    samp: 'inline',
    var: 'inline',
    cite: 'inline',
    q: 'inline',
    abbr: 'inline',
    dfn: 'inline',
    mark: 'inline',
    time: 'inline',
    data: 'inline',
    b: 'inline',
    i: 'inline',
    u: 'inline',
    s: 'inline',
    sub: 'inline',
    sup: 'inline',
    bdi: 'inline',
    bdo: 'inline',
    ruby: 'ruby',
    rt: 'ruby-text',
    rp: 'none',
    slot: 'contents',
    picture: 'inline',
    map: 'inline',
    br: 'inline',
    wbr: 'inline'
  };

  // on<event> 屬性清單（掛在 Node 原型上，寫入 listener 清單）。
  var EVENT_HANDLER_PROPERTIES = [
    'abort',
    'animationend',
    'animationiteration',
    'animationstart',
    'auxclick',
    'beforeinput',
    'blur',
    'cancel',
    'canplay',
    'canplaythrough',
    'change',
    'click',
    'close',
    'compositionend',
    'compositionstart',
    'compositionupdate',
    'contextmenu',
    'copy',
    'cuechange',
    'cut',
    'dblclick',
    'drag',
    'dragend',
    'dragenter',
    'dragleave',
    'dragover',
    'dragstart',
    'drop',
    'durationchange',
    'emptied',
    'ended',
    'error',
    'focus',
    'focusin',
    'focusout',
    'formdata',
    'gotpointercapture',
    'input',
    'invalid',
    'keydown',
    'keypress',
    'keyup',
    'load',
    'loadeddata',
    'loadedmetadata',
    'loadstart',
    'lostpointercapture',
    'mousedown',
    'mouseenter',
    'mouseleave',
    'mousemove',
    'mouseout',
    'mouseover',
    'mouseup',
    'paste',
    'pause',
    'play',
    'playing',
    'pointercancel',
    'pointerdown',
    'pointerenter',
    'pointerleave',
    'pointermove',
    'pointerout',
    'pointerover',
    'pointerup',
    'progress',
    'ratechange',
    'reset',
    'resize',
    'scroll',
    'search',
    'seeked',
    'seeking',
    'select',
    'selectionchange',
    'selectstart',
    'stalled',
    'submit',
    'suspend',
    'timeupdate',
    'toggle',
    'touchcancel',
    'touchend',
    'touchmove',
    'touchstart',
    'transitioncancel',
    'transitionend',
    'transitionrun',
    'transitionstart',
    'unload',
    'volumechange',
    'waiting',
    'wheel'
  ];

  // 預設會冒泡的事件類型（createEvent 未指定 bubbles 時採用）。
  var BUBBLING_EVENTS = [
    'auxclick',
    'beforeinput',
    'change',
    'click',
    'compositionend',
    'compositionstart',
    'compositionupdate',
    'contextmenu',
    'copy',
    'cut',
    'dblclick',
    'drag',
    'dragend',
    'dragenter',
    'dragleave',
    'dragover',
    'dragstart',
    'drop',
    'focusin',
    'focusout',
    'formdata',
    'input',
    'keydown',
    'keypress',
    'keyup',
    'mousedown',
    'mousemove',
    'mouseout',
    'mouseover',
    'mouseup',
    'paste',
    'pointercancel',
    'pointerdown',
    'pointermove',
    'pointerout',
    'pointerover',
    'pointerup',
    'reset',
    'search',
    'select',
    'selectstart',
    'submit',
    'touchcancel',
    'touchend',
    'touchmove',
    'touchstart',
    'transitioncancel',
    'transitionend',
    'transitionrun',
    'transitionstart',
    'wheel'
  ];

  // 不可取消（preventDefault 無效語意上不適用）的事件類型。
  var NON_CANCELABLE_EVENTS = [
    'abort',
    'animationend',
    'animationiteration',
    'animationstart',
    'blur',
    'canplay',
    'canplaythrough',
    'change',
    'close',
    'durationchange',
    'emptied',
    'ended',
    'error',
    'focus',
    'load',
    'loadeddata',
    'loadedmetadata',
    'loadstart',
    'mouseenter',
    'mouseleave',
    'pause',
    'play',
    'playing',
    'pointerenter',
    'pointerleave',
    'progress',
    'ratechange',
    'resize',
    'scroll',
    'seeked',
    'seeking',
    'stalled',
    'suspend',
    'timeupdate',
    'toggle',
    'volumechange',
    'waiting'
  ];

  function toSet(list) {
    var set = {};
    for (var i = 0; i < list.length; i++) {
      set[list[i]] = true;
    }
    return set;
  }

  var VOID_SET = toSet(VOID_ELEMENTS);
  var BOOLEAN_ATTR_SET = toSet(BOOLEAN_ATTRIBUTES);
  var RAW_TEXT_SET = toSet(RAW_TEXT_ELEMENTS);
  var RCDATA_SET = toSet(RCDATA_ELEMENTS);
  var BLOCK_SET = toSet(BLOCK_ELEMENTS);
  var HEADING_SET = toSet(HEADING_ELEMENTS);
  var FORM_CONTROL_SET = toSet(FORM_CONTROL_ELEMENTS);
  var LABELABLE_SET = toSet(LABELABLE_ELEMENTS);
  var FOCUSABLE_SET = toSet(FOCUSABLE_ELEMENTS);
  var BUBBLING_SET = toSet(BUBBLING_EVENTS);
  var NON_CANCELABLE_SET = toSet(NON_CANCELABLE_EVENTS);

  var KNOWN_TAG_MAP = {};
  for (var kt = 0; kt < KNOWN_TAGS.length; kt++) {
    KNOWN_TAG_MAP[KNOWN_TAGS[kt][0]] = KNOWN_TAGS[kt][1];
  }

  // el.style 的 camelCase 屬性清單（accessor 逐一註冊到 style 物件）。
  var STYLE_PROPERTIES = [
    'accentColor',
    'alignContent',
    'alignItems',
    'alignSelf',
    'alignmentBaseline',
    'all',
    'animation',
    'animationDelay',
    'animationDirection',
    'animationDuration',
    'animationFillMode',
    'animationIterationCount',
    'animationName',
    'animationPlayState',
    'animationTimingFunction',
    'appearance',
    'aspectRatio',
    'backdropFilter',
    'backfaceVisibility',
    'background',
    'backgroundAttachment',
    'backgroundBlendMode',
    'backgroundClip',
    'backgroundColor',
    'backgroundImage',
    'backgroundOrigin',
    'backgroundPosition',
    'backgroundPositionX',
    'backgroundPositionY',
    'backgroundRepeat',
    'backgroundSize',
    'baselineShift',
    'blockSize',
    'border',
    'borderBlock',
    'borderBlockColor',
    'borderBlockEnd',
    'borderBlockEndColor',
    'borderBlockEndStyle',
    'borderBlockEndWidth',
    'borderBlockStart',
    'borderBlockStartColor',
    'borderBlockStartStyle',
    'borderBlockStartWidth',
    'borderBlockStyle',
    'borderBlockWidth',
    'borderBottom',
    'borderBottomColor',
    'borderBottomLeftRadius',
    'borderBottomRightRadius',
    'borderBottomStyle',
    'borderBottomWidth',
    'borderCollapse',
    'borderColor',
    'borderEndEndRadius',
    'borderEndStartRadius',
    'borderImage',
    'borderImageOutset',
    'borderImageRepeat',
    'borderImageSlice',
    'borderImageSource',
    'borderImageWidth',
    'borderInline',
    'borderInlineColor',
    'borderInlineEnd',
    'borderInlineEndColor',
    'borderInlineEndStyle',
    'borderInlineEndWidth',
    'borderInlineStart',
    'borderInlineStartColor',
    'borderInlineStartStyle',
    'borderInlineStartWidth',
    'borderInlineStyle',
    'borderInlineWidth',
    'borderLeft',
    'borderLeftColor',
    'borderLeftStyle',
    'borderLeftWidth',
    'borderRadius',
    'borderRight',
    'borderRightColor',
    'borderRightStyle',
    'borderRightWidth',
    'borderSpacing',
    'borderStartEndRadius',
    'borderStartStartRadius',
    'borderStyle',
    'borderTop',
    'borderTopColor',
    'borderTopLeftRadius',
    'borderTopRightRadius',
    'borderTopStyle',
    'borderTopWidth',
    'borderWidth',
    'bottom',
    'boxDecorationBreak',
    'boxShadow',
    'boxSizing',
    'breakAfter',
    'breakBefore',
    'breakInside',
    'captionSide',
    'caretColor',
    'clear',
    'clip',
    'clipPath',
    'clipRule',
    'color',
    'colorScheme',
    'columnCount',
    'columnFill',
    'columnGap',
    'columnRule',
    'columnRuleColor',
    'columnRuleStyle',
    'columnRuleWidth',
    'columnSpan',
    'columnWidth',
    'columns',
    'contain',
    'container',
    'containerName',
    'containerType',
    'content',
    'contentVisibility',
    'counterIncrement',
    'counterReset',
    'counterSet',
    'cursor',
    'direction',
    'display',
    'dominantBaseline',
    'emptyCells',
    'fill',
    'fillOpacity',
    'fillRule',
    'filter',
    'flex',
    'flexBasis',
    'flexDirection',
    'flexFlow',
    'flexGrow',
    'flexShrink',
    'flexWrap',
    'float',
    'floodColor',
    'floodOpacity',
    'font',
    'fontFamily',
    'fontFeatureSettings',
    'fontKerning',
    'fontOpticalSizing',
    'fontPalette',
    'fontSize',
    'fontSizeAdjust',
    'fontStretch',
    'fontStyle',
    'fontSynthesis',
    'fontVariant',
    'fontVariantCaps',
    'fontVariantEastAsian',
    'fontVariantLigatures',
    'fontVariantNumeric',
    'fontVariantPosition',
    'fontVariationSettings',
    'fontWeight',
    'forcedColorAdjust',
    'gap',
    'grid',
    'gridArea',
    'gridAutoColumns',
    'gridAutoFlow',
    'gridAutoRows',
    'gridColumn',
    'gridColumnEnd',
    'gridColumnGap',
    'gridColumnStart',
    'gridGap',
    'gridRow',
    'gridRowEnd',
    'gridRowGap',
    'gridRowStart',
    'gridTemplate',
    'gridTemplateAreas',
    'gridTemplateColumns',
    'gridTemplateRows',
    'hangingPunctuation',
    'height',
    'hyphens',
    'imageOrientation',
    'imageRendering',
    'inlineSize',
    'inset',
    'insetBlock',
    'insetBlockEnd',
    'insetBlockStart',
    'insetInline',
    'insetInlineEnd',
    'insetInlineStart',
    'isolation',
    'justifyContent',
    'justifyItems',
    'justifySelf',
    'left',
    'letterSpacing',
    'lightingColor',
    'lineBreak',
    'lineHeight',
    'listStyle',
    'listStyleImage',
    'listStylePosition',
    'listStyleType',
    'margin',
    'marginBlock',
    'marginBlockEnd',
    'marginBlockStart',
    'marginBottom',
    'marginInline',
    'marginInlineEnd',
    'marginInlineStart',
    'marginLeft',
    'marginRight',
    'marginTop',
    'marker',
    'markerEnd',
    'markerMid',
    'markerStart',
    'mask',
    'maskClip',
    'maskComposite',
    'maskImage',
    'maskMode',
    'maskOrigin',
    'maskPosition',
    'maskRepeat',
    'maskSize',
    'maskType',
    'maxBlockSize',
    'maxHeight',
    'maxInlineSize',
    'maxWidth',
    'minBlockSize',
    'minHeight',
    'minInlineSize',
    'minWidth',
    'mixBlendMode',
    'objectFit',
    'objectPosition',
    'offset',
    'offsetAnchor',
    'offsetDistance',
    'offsetPath',
    'offsetPosition',
    'offsetRotate',
    'opacity',
    'order',
    'orphans',
    'outline',
    'outlineColor',
    'outlineOffset',
    'outlineStyle',
    'outlineWidth',
    'overflow',
    'overflowAnchor',
    'overflowBlock',
    'overflowClipMargin',
    'overflowInline',
    'overflowWrap',
    'overflowX',
    'overflowY',
    'overscrollBehavior',
    'overscrollBehaviorBlock',
    'overscrollBehaviorInline',
    'overscrollBehaviorX',
    'overscrollBehaviorY',
    'padding',
    'paddingBlock',
    'paddingBlockEnd',
    'paddingBlockStart',
    'paddingBottom',
    'paddingInline',
    'paddingInlineEnd',
    'paddingInlineStart',
    'paddingLeft',
    'paddingRight',
    'paddingTop',
    'page',
    'pageBreakAfter',
    'pageBreakBefore',
    'pageBreakInside',
    'paintOrder',
    'perspective',
    'perspectiveOrigin',
    'placeContent',
    'placeItems',
    'placeSelf',
    'pointerEvents',
    'position',
    'quotes',
    'resize',
    'right',
    'rotate',
    'rowGap',
    'rubyPosition',
    'scale',
    'scrollBehavior',
    'scrollMargin',
    'scrollMarginBlock',
    'scrollMarginBlockEnd',
    'scrollMarginBlockStart',
    'scrollMarginBottom',
    'scrollMarginInline',
    'scrollMarginInlineEnd',
    'scrollMarginInlineStart',
    'scrollMarginLeft',
    'scrollMarginRight',
    'scrollMarginTop',
    'scrollPadding',
    'scrollPaddingBlock',
    'scrollPaddingBlockEnd',
    'scrollPaddingBlockStart',
    'scrollPaddingBottom',
    'scrollPaddingInline',
    'scrollPaddingInlineEnd',
    'scrollPaddingInlineStart',
    'scrollPaddingLeft',
    'scrollPaddingRight',
    'scrollPaddingTop',
    'scrollSnapAlign',
    'scrollSnapStop',
    'scrollSnapType',
    'scrollbarColor',
    'scrollbarGutter',
    'scrollbarWidth',
    'shapeImageThreshold',
    'shapeMargin',
    'shapeOutside',
    'shapeRendering',
    'stopColor',
    'stopOpacity',
    'stroke',
    'strokeDasharray',
    'strokeDashoffset',
    'strokeLinecap',
    'strokeLinejoin',
    'strokeMiterlimit',
    'strokeOpacity',
    'strokeWidth',
    'tabSize',
    'tableLayout',
    'textAlign',
    'textAlignLast',
    'textAnchor',
    'textCombineUpright',
    'textDecoration',
    'textDecorationColor',
    'textDecorationLine',
    'textDecorationSkipInk',
    'textDecorationStyle',
    'textDecorationThickness',
    'textEmphasis',
    'textEmphasisColor',
    'textEmphasisPosition',
    'textEmphasisStyle',
    'textIndent',
    'textJustify',
    'textOrientation',
    'textOverflow',
    'textRendering',
    'textShadow',
    'textTransform',
    'textUnderlineOffset',
    'textUnderlinePosition',
    'top',
    'touchAction',
    'transform',
    'transformBox',
    'transformOrigin',
    'transformStyle',
    'transition',
    'transitionDelay',
    'transitionDuration',
    'transitionProperty',
    'transitionTimingFunction',
    'translate',
    'unicodeBidi',
    'userSelect',
    'vectorEffect',
    'verticalAlign',
    'visibility',
    'whiteSpace',
    'whiteSpaceCollapse',
    'widows',
    'width',
    'willChange',
    'wordBreak',
    'wordSpacing',
    'wordWrap',
    'writingMode',
    'zIndex',
    'zoom'
  ];

  var STYLE_PROPERTY_SET = toSet(STYLE_PROPERTIES);

  // 反射屬性表：[property 名, attribute 名, 型別]
  // 型別：string / boolean / number / url（url 目前回傳原始屬性值）。
  var REFLECTED_ATTRIBUTES = [
    ['id', 'id', 'string'],
    ['className', 'class', 'string'],
    ['title', 'title', 'string'],
    ['lang', 'lang', 'string'],
    ['dir', 'dir', 'string'],
    ['hidden', 'hidden', 'boolean'],
    ['accessKey', 'accesskey', 'string'],
    ['draggable', 'draggable', 'boolean-string'],
    ['contentEditable', 'contenteditable', 'boolean-string'],
    ['spellcheck', 'spellcheck', 'boolean-string'],
    ['translate', 'translate', 'boolean-string'],
    ['slot', 'slot', 'string'],
    ['nonce', 'nonce', 'string'],
    ['autocapitalize', 'autocapitalize', 'string'],
    ['inputMode', 'inputmode', 'string'],
    ['enterKeyHint', 'enterkeyhint', 'string'],
    ['role', 'role', 'string'],
    ['name', 'name', 'string'],
    ['type', 'type', 'string'],
    ['href', 'href', 'url'],
    ['src', 'src', 'url'],
    ['alt', 'alt', 'string'],
    ['placeholder', 'placeholder', 'string'],
    ['readOnly', 'readonly', 'boolean'],
    ['multiple', 'multiple', 'boolean'],
    ['disabled', 'disabled', 'boolean'],
    ['required', 'required', 'boolean'],
    ['autofocus', 'autofocus', 'boolean'],
    ['autocomplete', 'autocomplete', 'string'],
    ['pattern', 'pattern', 'string'],
    ['min', 'min', 'string'],
    ['max', 'max', 'string'],
    ['step', 'step', 'string'],
    ['maxLength', 'maxlength', 'number'],
    ['minLength', 'minlength', 'number'],
    ['size', 'size', 'number'],
    ['rows', 'rows', 'number'],
    ['cols', 'cols', 'number'],
    ['wrap', 'wrap', 'string'],
    ['accept', 'accept', 'string'],
    ['capture', 'capture', 'string'],
    ['list', 'list', 'string'],
    ['formAction', 'formaction', 'url'],
    ['formMethod', 'formmethod', 'string'],
    ['formEnctype', 'formenctype', 'string'],
    ['formTarget', 'formtarget', 'string'],
    ['formNoValidate', 'formnovalidate', 'boolean'],
    ['action', 'action', 'url'],
    ['method', 'method', 'string'],
    ['enctype', 'enctype', 'string'],
    ['target', 'target', 'string'],
    ['rel', 'rel', 'string'],
    ['download', 'download', 'string'],
    ['hreflang', 'hreflang', 'string'],
    ['ping', 'ping', 'string'],
    ['referrerPolicy', 'referrerpolicy', 'string'],
    ['htmlFor', 'for', 'string'],
    ['label', 'label', 'string'],
    ['media', 'media', 'string'],
    ['sizes', 'sizes', 'string'],
    ['srcset', 'srcset', 'string'],
    ['crossOrigin', 'crossorigin', 'string'],
    ['decoding', 'decoding', 'string'],
    ['loading', 'loading', 'string'],
    ['fetchPriority', 'fetchpriority', 'string'],
    ['width', 'width', 'number'],
    ['height', 'height', 'number'],
    ['useMap', 'usemap', 'string'],
    ['isMap', 'ismap', 'boolean'],
    ['coords', 'coords', 'string'],
    ['shape', 'shape', 'string'],
    ['open', 'open', 'boolean'],
    ['controls', 'controls', 'boolean'],
    ['loop', 'loop', 'boolean'],
    ['muted', 'muted', 'boolean'],
    ['autoplay', 'autoplay', 'boolean'],
    ['preload', 'preload', 'string'],
    ['poster', 'poster', 'url'],
    ['playsInline', 'playsinline', 'boolean'],
    ['async', 'async', 'boolean'],
    ['defer', 'defer', 'boolean'],
    ['charset', 'charset', 'string'],
    ['content', 'content', 'string'],
    ['httpEquiv', 'http-equiv', 'string'],
    ['scheme', 'scheme', 'string'],
    ['colSpan', 'colspan', 'number'],
    ['rowSpan', 'rowspan', 'number'],
    ['headers', 'headers', 'string'],
    ['abbr', 'abbr', 'string'],
    ['scope', 'scope', 'string'],
    ['span', 'span', 'number'],
    ['start', 'start', 'number'],
    ['reversed', 'reversed', 'boolean'],
    ['valueAttr', 'value', 'string'],
    ['cite', 'cite', 'url'],
    ['dateTime', 'datetime', 'string'],
    ['data', 'data', 'url'],
    ['code', 'code', 'string'],
    ['codeBase', 'codebase', 'url'],
    ['codeType', 'codetype', 'string'],
    ['archive', 'archive', 'string'],
    ['standby', 'standby', 'string'],
    ['border', 'border', 'string'],
    ['frameBorder', 'frameborder', 'string'],
    ['longDesc', 'longdesc', 'url'],
    ['marginHeight', 'marginheight', 'string'],
    ['marginWidth', 'marginwidth', 'string'],
    ['scrolling', 'scrolling', 'string'],
    ['sandbox', 'sandbox', 'string'],
    ['srcdoc', 'srcdoc', 'string'],
    ['allow', 'allow', 'string'],
    ['allowFullscreen', 'allowfullscreen', 'boolean'],
    ['background', 'background', 'url'],
    ['bgColor', 'bgcolor', 'string'],
    ['align', 'align', 'string'],
    ['valign', 'valign', 'string'],
    ['cellPadding', 'cellpadding', 'string'],
    ['cellSpacing', 'cellspacing', 'string'],
    ['summary', 'summary', 'string'],
    ['axis', 'axis', 'string'],
    ['ch', 'char', 'string'],
    ['chOff', 'charoff', 'string'],
    ['noWrap', 'nowrap', 'boolean'],
    ['vAlign', 'valign', 'string'],
    ['clear', 'clear', 'string'],
    ['color', 'color', 'string'],
    ['face', 'face', 'string'],
    ['compact', 'compact', 'boolean'],
    ['declare', 'declare', 'boolean'],
    ['noHref', 'nohref', 'boolean'],
    ['noShade', 'noshade', 'boolean'],
    ['noValidate', 'novalidate', 'boolean'],
    ['acceptCharset', 'accept-charset', 'string'],
    ['manifest', 'manifest', 'url'],
    ['version', 'version', 'string'],
    ['xmlns', 'xmlns', 'string'],
    ['profile', 'profile', 'url'],
    ['prompt', 'prompt', 'string'],
    ['lowsrc', 'lowsrc', 'url'],
    ['dynsrc', 'dynsrc', 'url'],
    ['hspace', 'hspace', 'number'],
    ['vspace', 'vspace', 'number'],
    ['keyType', 'keytype', 'string'],
    ['challenge', 'challenge', 'string'],
    ['icon', 'icon', 'url'],
    ['radiogroup', 'radiogroup', 'string'],
    ['command', 'command', 'string'],
    ['default', 'default', 'boolean'],
    ['kind', 'kind', 'string'],
    ['srclang', 'srclang', 'string'],
    ['track', 'track', 'string'],
    ['high', 'high', 'number'],
    ['low', 'low', 'number'],
    ['optimum', 'optimum', 'number'],
    ['maxAttr', 'max', 'string'],
    ['itemScope', 'itemscope', 'boolean'],
    ['itemType', 'itemtype', 'string'],
    ['itemId', 'itemid', 'string'],
    ['itemProp', 'itemprop', 'string'],
    ['itemRef', 'itemref', 'string'],
    ['about', 'about', 'string'],
    ['property', 'property', 'string'],
    ['resource', 'resource', 'string'],
    ['datatype', 'datatype', 'string'],
    ['vocab', 'vocab', 'string'],
    ['inert', 'inert', 'boolean'],
    ['popover', 'popover', 'string'],
    ['anchor', 'anchor', 'string'],
    ['interestFor', 'interestfor', 'string'],
    ['commandFor', 'commandfor', 'string'],
    ['closedBy', 'closedby', 'string'],
    ['shadowRootMode', 'shadowrootmode', 'string'],
    ['shadowRootDelegatesFocus', 'shadowrootdelegatesfocus', 'boolean'],
    ['shadowRootClonable', 'shadowrootclonable', 'boolean'],
    ['shadowRootSerializable', 'shadowrootserializable', 'boolean'],
    ['blocking', 'blocking', 'string'],
    ['alpha', 'alpha', 'boolean'],
    ['colorSpace', 'colorspace', 'string'],
    ['willReadFrequently', 'willreadfrequently', 'boolean']
  ];

  // ARIA 反射屬性：ariaLabel -> aria-label 等。
  var ARIA_PROPERTIES = [
    'ariaAtomic',
    'ariaAutoComplete',
    'ariaBusy',
    'ariaChecked',
    'ariaColCount',
    'ariaColIndex',
    'ariaColIndexText',
    'ariaColSpan',
    'ariaControls',
    'ariaCurrent',
    'ariaDescribedBy',
    'ariaDescription',
    'ariaDetails',
    'ariaDisabled',
    'ariaDropEffect',
    'ariaErrorMessage',
    'ariaExpanded',
    'ariaFlowTo',
    'ariaGrabbed',
    'ariaHasPopup',
    'ariaHidden',
    'ariaInvalid',
    'ariaKeyShortcuts',
    'ariaLabel',
    'ariaLabelledBy',
    'ariaLevel',
    'ariaLive',
    'ariaModal',
    'ariaMultiLine',
    'ariaMultiSelectable',
    'ariaOrientation',
    'ariaOwns',
    'ariaPlaceholder',
    'ariaPosInSet',
    'ariaPressed',
    'ariaReadOnly',
    'ariaRelevant',
    'ariaRequired',
    'ariaRoleDescription',
    'ariaRowCount',
    'ariaRowIndex',
    'ariaRowIndexText',
    'ariaRowSpan',
    'ariaSelected',
    'ariaSetSize',
    'ariaSort',
    'ariaValueMax',
    'ariaValueMin',
    'ariaValueNow',
    'ariaValueText'
  ];

  // 常用具名字元參照（fallback parser / serializer 用）。
  var HTML_ENTITIES = {
    quot: '\u0022',
    amp: '\u0026',
    apos: '\u0027',
    lt: '\u003C',
    gt: '\u003E',
    nbsp: '\u00A0',
    iexcl: '\u00A1',
    cent: '\u00A2',
    pound: '\u00A3',
    curren: '\u00A4',
    yen: '\u00A5',
    brvbar: '\u00A6',
    sect: '\u00A7',
    uml: '\u00A8',
    copy: '\u00A9',
    ordf: '\u00AA',
    laquo: '\u00AB',
    not: '\u00AC',
    shy: '\u00AD',
    reg: '\u00AE',
    macr: '\u00AF',
    deg: '\u00B0',
    plusmn: '\u00B1',
    sup2: '\u00B2',
    sup3: '\u00B3',
    acute: '\u00B4',
    micro: '\u00B5',
    para: '\u00B6',
    middot: '\u00B7',
    cedil: '\u00B8',
    sup1: '\u00B9',
    ordm: '\u00BA',
    raquo: '\u00BB',
    frac14: '\u00BC',
    frac12: '\u00BD',
    frac34: '\u00BE',
    iquest: '\u00BF',
    Agrave: '\u00C0',
    Aacute: '\u00C1',
    Acirc: '\u00C2',
    Atilde: '\u00C3',
    Auml: '\u00C4',
    Aring: '\u00C5',
    AElig: '\u00C6',
    Ccedil: '\u00C7',
    Egrave: '\u00C8',
    Eacute: '\u00C9',
    Ecirc: '\u00CA',
    Euml: '\u00CB',
    Igrave: '\u00CC',
    Iacute: '\u00CD',
    Icirc: '\u00CE',
    Iuml: '\u00CF',
    ETH: '\u00D0',
    Ntilde: '\u00D1',
    Ograve: '\u00D2',
    Oacute: '\u00D3',
    Ocirc: '\u00D4',
    Otilde: '\u00D5',
    Ouml: '\u00D6',
    times: '\u00D7',
    Oslash: '\u00D8',
    Ugrave: '\u00D9',
    Uacute: '\u00DA',
    Ucirc: '\u00DB',
    Uuml: '\u00DC',
    Yacute: '\u00DD',
    THORN: '\u00DE',
    szlig: '\u00DF',
    agrave: '\u00E0',
    aacute: '\u00E1',
    acirc: '\u00E2',
    atilde: '\u00E3',
    auml: '\u00E4',
    aring: '\u00E5',
    aelig: '\u00E6',
    ccedil: '\u00E7',
    egrave: '\u00E8',
    eacute: '\u00E9',
    ecirc: '\u00EA',
    euml: '\u00EB',
    igrave: '\u00EC',
    iacute: '\u00ED',
    icirc: '\u00EE',
    iuml: '\u00EF',
    eth: '\u00F0',
    ntilde: '\u00F1',
    ograve: '\u00F2',
    oacute: '\u00F3',
    ocirc: '\u00F4',
    otilde: '\u00F5',
    ouml: '\u00F6',
    divide: '\u00F7',
    oslash: '\u00F8',
    ugrave: '\u00F9',
    uacute: '\u00FA',
    ucirc: '\u00FB',
    uuml: '\u00FC',
    yacute: '\u00FD',
    thorn: '\u00FE',
    yuml: '\u00FF',
    OElig: '\u0152',
    oelig: '\u0153',
    Scaron: '\u0160',
    scaron: '\u0161',
    Yuml: '\u0178',
    fnof: '\u0192',
    circ: '\u02C6',
    tilde: '\u02DC',
    Alpha: '\u0391',
    Beta: '\u0392',
    Gamma: '\u0393',
    Delta: '\u0394',
    Epsilon: '\u0395',
    Zeta: '\u0396',
    Eta: '\u0397',
    Theta: '\u0398',
    Iota: '\u0399',
    Kappa: '\u039A',
    Lambda: '\u039B',
    Mu: '\u039C',
    Nu: '\u039D',
    Xi: '\u039E',
    Omicron: '\u039F',
    Pi: '\u03A0',
    Rho: '\u03A1',
    Sigma: '\u03A3',
    Tau: '\u03A4',
    Upsilon: '\u03A5',
    Phi: '\u03A6',
    Chi: '\u03A7',
    Psi: '\u03A8',
    Omega: '\u03A9',
    alpha: '\u03B1',
    beta: '\u03B2',
    gamma: '\u03B3',
    delta: '\u03B4',
    epsilon: '\u03B5',
    zeta: '\u03B6',
    eta: '\u03B7',
    theta: '\u03B8',
    iota: '\u03B9',
    kappa: '\u03BA',
    lambda: '\u03BB',
    mu: '\u03BC',
    nu: '\u03BD',
    xi: '\u03BE',
    omicron: '\u03BF',
    pi: '\u03C0',
    rho: '\u03C1',
    sigmaf: '\u03C2',
    sigma: '\u03C3',
    tau: '\u03C4',
    upsilon: '\u03C5',
    phi: '\u03C6',
    chi: '\u03C7',
    psi: '\u03C8',
    omega: '\u03C9',
    thetasym: '\u03D1',
    upsih: '\u03D2',
    piv: '\u03D6',
    ensp: '\u2002',
    emsp: '\u2003',
    thinsp: '\u2009',
    zwnj: '\u200C',
    zwj: '\u200D',
    lrm: '\u200E',
    rlm: '\u200F',
    ndash: '\u2013',
    mdash: '\u2014',
    lsquo: '\u2018',
    rsquo: '\u2019',
    sbquo: '\u201A',
    ldquo: '\u201C',
    rdquo: '\u201D',
    bdquo: '\u201E',
    dagger: '\u2020',
    Dagger: '\u2021',
    bull: '\u2022',
    hellip: '\u2026',
    permil: '\u2030',
    prime: '\u2032',
    Prime: '\u2033',
    lsaquo: '\u2039',
    rsaquo: '\u203A',
    oline: '\u203E',
    frasl: '\u2044',
    euro: '\u20AC',
    image: '\u2111',
    weierp: '\u2118',
    real: '\u211C',
    trade: '\u2122',
    alefsym: '\u2135',
    larr: '\u2190',
    uarr: '\u2191',
    rarr: '\u2192',
    darr: '\u2193',
    harr: '\u2194',
    crarr: '\u21B5',
    lArr: '\u21D0',
    uArr: '\u21D1',
    rArr: '\u21D2',
    dArr: '\u21D3',
    hArr: '\u21D4',
    forall: '\u2200',
    part: '\u2202',
    exist: '\u2203',
    empty: '\u2205',
    nabla: '\u2207',
    isin: '\u2208',
    notin: '\u2209',
    ni: '\u220B',
    prod: '\u220F',
    sum: '\u2211',
    minus: '\u2212',
    lowast: '\u2217',
    radic: '\u221A',
    prop: '\u221D',
    infin: '\u221E',
    ang: '\u2220',
    and: '\u2227',
    or: '\u2228',
    cap: '\u2229',
    cup: '\u222A',
    int: '\u222B',
    there4: '\u2234',
    sim: '\u223C',
    cong: '\u2245',
    asymp: '\u2248',
    ne: '\u2260',
    equiv: '\u2261',
    le: '\u2264',
    ge: '\u2265',
    sub: '\u2282',
    sup: '\u2283',
    nsub: '\u2284',
    sube: '\u2286',
    supe: '\u2287',
    oplus: '\u2295',
    otimes: '\u2297',
    perp: '\u22A5',
    sdot: '\u22C5',
    lceil: '\u2308',
    rceil: '\u2309',
    lfloor: '\u230A',
    rfloor: '\u230B',
    lang: '\u27E8',
    rang: '\u27E9',
    loz: '\u25CA',
    spades: '\u2660',
    clubs: '\u2663',
    hearts: '\u2665',
    diams: '\u2666'
  };

  // CSS 具名顏色（normalizeColor 與 style 值正規化用）。
  var CSS_COLORS = {
    aliceblue: '#f0f8ff',
    antiquewhite: '#faebd7',
    aqua: '#00ffff',
    aquamarine: '#7fffd4',
    azure: '#f0ffff',
    beige: '#f5f5dc',
    bisque: '#ffe4c4',
    black: '#000000',
    blanchedalmond: '#ffebcd',
    blue: '#0000ff',
    blueviolet: '#8a2be2',
    brown: '#a52a2a',
    burlywood: '#deb887',
    cadetblue: '#5f9ea0',
    chartreuse: '#7fff00',
    chocolate: '#d2691e',
    coral: '#ff7f50',
    cornflowerblue: '#6495ed',
    cornsilk: '#fff8dc',
    crimson: '#dc143c',
    cyan: '#00ffff',
    darkblue: '#00008b',
    darkcyan: '#008b8b',
    darkgoldenrod: '#b8860b',
    darkgray: '#a9a9a9',
    darkgreen: '#006400',
    darkgrey: '#a9a9a9',
    darkkhaki: '#bdb76b',
    darkmagenta: '#8b008b',
    darkolivegreen: '#556b2f',
    darkorange: '#ff8c00',
    darkorchid: '#9932cc',
    darkred: '#8b0000',
    darksalmon: '#e9967a',
    darkseagreen: '#8fbc8f',
    darkslateblue: '#483d8b',
    darkslategray: '#2f4f4f',
    darkslategrey: '#2f4f4f',
    darkturquoise: '#00ced1',
    darkviolet: '#9400d3',
    deeppink: '#ff1493',
    deepskyblue: '#00bfff',
    dimgray: '#696969',
    dimgrey: '#696969',
    dodgerblue: '#1e90ff',
    firebrick: '#b22222',
    floralwhite: '#fffaf0',
    forestgreen: '#228b22',
    fuchsia: '#ff00ff',
    gainsboro: '#dcdcdc',
    ghostwhite: '#f8f8ff',
    gold: '#ffd700',
    goldenrod: '#daa520',
    gray: '#808080',
    green: '#008000',
    greenyellow: '#adff2f',
    grey: '#808080',
    honeydew: '#f0fff0',
    hotpink: '#ff69b4',
    indianred: '#cd5c5c',
    indigo: '#4b0082',
    ivory: '#fffff0',
    khaki: '#f0e68c',
    lavender: '#e6e6fa',
    lavenderblush: '#fff0f5',
    lawngreen: '#7cfc00',
    lemonchiffon: '#fffacd',
    lightblue: '#add8e6',
    lightcoral: '#f08080',
    lightcyan: '#e0ffff',
    lightgoldenrodyellow: '#fafad2',
    lightgray: '#d3d3d3',
    lightgreen: '#90ee90',
    lightgrey: '#d3d3d3',
    lightpink: '#ffb6c1',
    lightsalmon: '#ffa07a',
    lightseagreen: '#20b2aa',
    lightskyblue: '#87cefa',
    lightslategray: '#778899',
    lightslategrey: '#778899',
    lightsteelblue: '#b0c4de',
    lightyellow: '#ffffe0',
    lime: '#00ff00',
    limegreen: '#32cd32',
    linen: '#faf0e6',
    magenta: '#ff00ff',
    maroon: '#800000',
    mediumaquamarine: '#66cdaa',
    mediumblue: '#0000cd',
    mediumorchid: '#ba55d3',
    mediumpurple: '#9370db',
    mediumseagreen: '#3cb371',
    mediumslateblue: '#7b68ee',
    mediumspringgreen: '#00fa9a',
    mediumturquoise: '#48d1cc',
    mediumvioletred: '#c71585',
    midnightblue: '#191970',
    mintcream: '#f5fffa',
    mistyrose: '#ffe4e1',
    moccasin: '#ffe4b5',
    navajowhite: '#ffdead',
    navy: '#000080',
    oldlace: '#fdf5e6',
    olive: '#808000',
    olivedrab: '#6b8e23',
    orange: '#ffa500',
    orangered: '#ff4500',
    orchid: '#da70d6',
    palegoldenrod: '#eee8aa',
    palegreen: '#98fb98',
    paleturquoise: '#afeeee',
    palevioletred: '#db7093',
    papayawhip: '#ffefd5',
    peachpuff: '#ffdab9',
    peru: '#cd853f',
    pink: '#ffc0cb',
    plum: '#dda0dd',
    powderblue: '#b0e0e6',
    purple: '#800080',
    rebeccapurple: '#663399',
    red: '#ff0000',
    rosybrown: '#bc8f8f',
    royalblue: '#4169e1',
    saddlebrown: '#8b4513',
    salmon: '#fa8072',
    sandybrown: '#f4a460',
    seagreen: '#2e8b57',
    seashell: '#fff5ee',
    sienna: '#a0522d',
    silver: '#c0c0c0',
    skyblue: '#87ceeb',
    slateblue: '#6a5acd',
    slategray: '#708090',
    slategrey: '#708090',
    snow: '#fffafa',
    springgreen: '#00ff7f',
    steelblue: '#4682b4',
    tan: '#d2b48c',
    teal: '#008080',
    thistle: '#d8bfd8',
    tomato: '#ff6347',
    turquoise: '#40e0d0',
    violet: '#ee82ee',
    wheat: '#f5deb3',
    white: '#ffffff',
    whitesmoke: '#f5f5f5',
    yellow: '#ffff00',
    yellowgreen: '#9acd32'
  };

  /* ================================================================
   * 二、通用工具
   * ================================================================ */

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function isNode(value) {
    return !!value &&
      typeof value === 'object' &&
      typeof value.nodeType === 'number' &&
      Array.isArray(value.childNodes);
  }

  function isElementNode(value) {
    return isNode(value) && value.nodeType === NODE_TYPE.ELEMENT_NODE;
  }

  function isTextNode(value) {
    return isNode(value) && value.nodeType === NODE_TYPE.TEXT_NODE;
  }

  function isCommentNode(value) {
    return isNode(value) && value.nodeType === NODE_TYPE.COMMENT_NODE;
  }

  function isDocumentNode(value) {
    return isNode(value) && value.nodeType === NODE_TYPE.DOCUMENT_NODE;
  }

  function isFragmentNode(value) {
    return isNode(value) &&
      value.nodeType === NODE_TYPE.DOCUMENT_FRAGMENT_NODE;
  }

  function toStringValue(value) {
    if (value === null || value === undefined) {
      return '';
    }
    return String(value);
  }

  function trimString(value) {
    return toStringValue(value).replace(/^\s+|\s+$/g, '');
  }

  function collapseWhitespace(value) {
    return toStringValue(value).replace(/[\t\n\f\r ]+/g, ' ');
  }

  function normalizeWhitespace(value) {
    return trimString(collapseWhitespace(value));
  }

  function splitTokens(value) {
    var text = normalizeWhitespace(value);
    if (!text) {
      return [];
    }
    return text.split(' ');
  }

  function uniqueTokens(list) {
    var seen = {};
    var out = [];
    for (var i = 0; i < list.length; i++) {
      if (!seen[list[i]]) {
        seen[list[i]] = true;
        out.push(list[i]);
      }
    }
    return out;
  }

  function camelToKebab(name) {
    var text = toStringValue(name);
    if (text.indexOf('--') === 0) {
      return text;
    }
    if (text === 'cssFloat') {
      return 'float';
    }
    var out = text.replace(/([A-Z])/g, '-$1').toLowerCase();
    if (out.indexOf('webkit-') === 0 || out.indexOf('moz-') === 0 ||
        out.indexOf('ms-') === 0 || out.indexOf('o-') === 0) {
      out = '-' + out;
    }
    return out;
  }

  function kebabToCamel(name) {
    var text = toStringValue(name);
    if (text.indexOf('--') === 0) {
      return text;
    }
    if (text === 'float') {
      return 'cssFloat';
    }
    var prefix = '';
    var body = text;
    if (body.charAt(0) === '-') {
      prefix = '';
      body = body.slice(1);
    }
    var camel = body.replace(/-([a-z0-9])/g, function (match, ch) {
      return ch.toUpperCase();
    });
    if (text.charAt(0) === '-' && camel.length > 0) {
      camel = camel.charAt(0).toUpperCase() + camel.slice(1);
    }
    return prefix + camel;
  }

  function dataAttrToDatasetKey(attrName) {
    var body = attrName.slice(5);
    return body.replace(/-([a-z])/g, function (match, ch) {
      return ch.toUpperCase();
    });
  }

  function datasetKeyToDataAttr(key) {
    var body = toStringValue(key).replace(/([A-Z])/g, '-$1').toLowerCase();
    return 'data-' + body;
  }

  function ariaPropertyToAttr(prop) {
    return 'aria-' + prop.slice(4).replace(/([A-Z])/g, '-$1').toLowerCase()
      .replace(/^-/, '');
  }

  function escapeHtmlText(value) {
    return toStringValue(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\u00A0/g, '&nbsp;');
  }

  function escapeHtmlAttribute(value) {
    return toStringValue(value)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\u00A0/g, '&nbsp;');
  }

  function decodeEntities(value) {
    var text = toStringValue(value);
    if (text.indexOf('&') === -1) {
      return text;
    }
    return text.replace(
      /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g,
      function (match, body) {
        if (body.charAt(0) === '#') {
          var code;
          if (body.charAt(1) === 'x' || body.charAt(1) === 'X') {
            code = parseInt(body.slice(2), 16);
          } else {
            code = parseInt(body.slice(1), 10);
          }
          if (!isFinite(code) || code <= 0 || code > 0x10FFFF) {
            return '\uFFFD';
          }
          if (code >= 0xD800 && code <= 0xDFFF) {
            return '\uFFFD';
          }
          if (typeof String.fromCodePoint === 'function') {
            return String.fromCodePoint(code);
          }
          return String.fromCharCode(code);
        }
        if (hasOwn(HTML_ENTITIES, body)) {
          return HTML_ENTITIES[body];
        }
        return match;
      }
    );
  }

  function encodeEntities(value) {
    return escapeHtmlText(value).replace(/"/g, '&quot;');
  }

  function clampNumber(value, min, max) {
    var n = Number(value);
    if (!isFinite(n)) {
      return min;
    }
    if (n < min) {
      return min;
    }
    if (n > max) {
      return max;
    }
    return n;
  }

  function parseNumberOr(value, fallback) {
    var n = parseFloat(value);
    return isFinite(n) ? n : fallback;
  }

  function parseIntegerOr(value, fallback) {
    var n = parseInt(value, 10);
    return isFinite(n) ? n : fallback;
  }

  function formatCssNumber(value) {
    var n = Number(value);
    if (!isFinite(n)) {
      return '0';
    }
    var rounded = Math.round(n * 100000) / 100000;
    var text = String(rounded);
    if (text.indexOf('e') !== -1 || text.indexOf('E') !== -1) {
      text = rounded.toFixed(5).replace(/0+$/, '').replace(/\.$/, '');
    }
    return text === '-0' ? '0' : text;
  }

  function normalizeColor(value) {
    var text = trimString(value).toLowerCase();
    if (!text) {
      return '';
    }
    if (text === 'transparent') {
      return 'rgba(0, 0, 0, 0)';
    }
    if (hasOwn(CSS_COLORS, text)) {
      return CSS_COLORS[text];
    }
    var hexMatch = /^#([0-9a-f]{3,8})$/.exec(text);
    if (hexMatch) {
      var hex = hexMatch[1];
      if (hex.length === 3 || hex.length === 4) {
        var expanded = '';
        for (var i = 0; i < hex.length; i++) {
          expanded += hex.charAt(i) + hex.charAt(i);
        }
        hex = expanded;
      }
      return '#' + hex;
    }
    var rgbMatch = /^rgba?\(\s*([0-9.]+%?)\s*,\s*([0-9.]+%?)\s*,\s*([0-9.]+%?)(?:\s*,\s*([0-9.]+%?))?\s*\)$/
      .exec(text);
    if (rgbMatch) {
      var parts = [];
      for (var c = 1; c <= 3; c++) {
        var raw = rgbMatch[c];
        var channel;
        if (raw.charAt(raw.length - 1) === '%') {
          channel = Math.round(parseFloat(raw) * 255 / 100);
        } else {
          channel = Math.round(parseFloat(raw));
        }
        parts.push(clampNumber(channel, 0, 255));
      }
      if (rgbMatch[4] === undefined) {
        var outHex = '#';
        for (var h = 0; h < parts.length; h++) {
          var piece = parts[h].toString(16);
          outHex += piece.length === 1 ? '0' + piece : piece;
        }
        return outHex;
      }
      var alphaRaw = rgbMatch[4];
      var alpha = alphaRaw.charAt(alphaRaw.length - 1) === '%'
        ? parseFloat(alphaRaw) / 100
        : parseFloat(alphaRaw);
      alpha = clampNumber(alpha, 0, 1);
      return 'rgba(' + parts[0] + ', ' + parts[1] + ', ' + parts[2] +
        ', ' + formatCssNumber(alpha) + ')';
    }
    return text;
  }

  function isColorValue(value) {
    var text = trimString(value).toLowerCase();
    if (!text) {
      return false;
    }
    if (hasOwn(CSS_COLORS, text)) {
      return true;
    }
    if (text === 'transparent' || text === 'currentcolor') {
      return true;
    }
    return /^#[0-9a-f]{3,8}$/.test(text) ||
      /^(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\(/.test(text);
  }

  function splitCssList(value) {
    var text = toStringValue(value);
    var parts = [];
    var depth = 0;
    var quote = '';
    var current = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (quote) {
        current += ch;
        if (ch === quote && text.charAt(i - 1) !== '\\') {
          quote = '';
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        current += ch;
        continue;
      }
      if (ch === '(' || ch === '[' || ch === '{') {
        depth++;
      }
      if (ch === ')' || ch === ']' || ch === '}') {
        depth = Math.max(0, depth - 1);
      }
      if (ch === ',' && depth === 0) {
        parts.push(trimString(current));
        current = '';
        continue;
      }
      current += ch;
    }
    if (trimString(current) !== '' || parts.length === 0) {
      parts.push(trimString(current));
    }
    return parts;
  }

  function splitCssTokens(value) {
    var text = toStringValue(value);
    var tokens = [];
    var depth = 0;
    var quote = '';
    var current = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (quote) {
        current += ch;
        if (ch === quote && text.charAt(i - 1) !== '\\') {
          quote = '';
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        current += ch;
        continue;
      }
      if (ch === '(' || ch === '[') {
        depth++;
      }
      if (ch === ')' || ch === ']') {
        depth = Math.max(0, depth - 1);
      }
      if (/\s/.test(ch) && depth === 0) {
        if (current !== '') {
          tokens.push(current);
          current = '';
        }
        continue;
      }
      current += ch;
    }
    if (current !== '') {
      tokens.push(current);
    }
    return tokens;
  }

  function domError(name, message) {
    var err = new Error(message);
    err.name = name;
    err.code = 0;
    return err;
  }

  function notFoundError(message) {
    return domError('NotFoundError', message || '找不到指定的節點');
  }

  function hierarchyError(message) {
    return domError(
      'HierarchyRequestError',
      message || '不允許的節點階層操作'
    );
  }

  function invalidCharacterError(message) {
    return domError(
      'InvalidCharacterError',
      message || '名稱包含不合法字元'
    );
  }

  function syntaxError(message) {
    var err = new Error(message || '語法錯誤');
    err.name = 'SyntaxError';
    return err;
  }

  function validateTagName(tag) {
    var text = toStringValue(tag);
    if (!/^[a-zA-Z][a-zA-Z0-9._-]*$/.test(text)) {
      throw invalidCharacterError('不合法的元素名稱：' + text);
    }
    return text.toLowerCase();
  }

  function validateAttributeName(name) {
    var text = toStringValue(name);
    if (!text || /[\s"'<>\/=]/.test(text)) {
      throw invalidCharacterError('不合法的屬性名稱：' + text);
    }
    return text.toLowerCase();
  }

  function validateToken(token, what) {
    var text = toStringValue(token);
    if (!text) {
      throw syntaxError((what || '權杖') + '不可為空');
    }
    if (/\s/.test(text)) {
      throw invalidCharacterError(
        (what || '權杖') + '不可包含空白：' + text
      );
    }
    return text;
  }

  function ownerDocumentOf(node) {
    if (!node) {
      return null;
    }
    if (node.nodeType === NODE_TYPE.DOCUMENT_NODE) {
      return node;
    }
    if (node.ownerDocument) {
      return node.ownerDocument;
    }
    var current = node.parentNode;
    while (current) {
      if (current.nodeType === NODE_TYPE.DOCUMENT_NODE) {
        return current;
      }
      if (current.ownerDocument) {
        return current.ownerDocument;
      }
      current = current.parentNode;
    }
    return null;
  }

  function rootOf(node) {
    var current = node;
    while (current && current.parentNode) {
      current = current.parentNode;
    }
    return current || null;
  }

  function ancestorsOf(node, includeSelf) {
    var out = [];
    var current = includeSelf ? node : (node ? node.parentNode : null);
    while (current) {
      out.push(current);
      current = current.parentNode;
    }
    return out;
  }

  function walkNodes(node, fn, thisArg) {
    if (!isNode(node) || typeof fn !== 'function') {
      return;
    }
    var stack = [node];
    while (stack.length > 0) {
      var current = stack.pop();
      var result = fn.call(thisArg, current);
      if (result === false) {
        continue;
      }
      var children = current.childNodes || [];
      for (var i = children.length - 1; i >= 0; i--) {
        stack.push(children[i]);
      }
    }
  }

  function findAllNodes(node, predicate) {
    var out = [];
    walkNodes(node, function (current) {
      if (predicate(current)) {
        out.push(current);
      }
    });
    return out;
  }

  function descendantElements(node, includeSelf) {
    var out = [];
    if (!isNode(node)) {
      return out;
    }
    if (includeSelf && isElementNode(node)) {
      out.push(node);
    }
    var stack = [];
    var children = node.childNodes || [];
    for (var i = children.length - 1; i >= 0; i--) {
      stack.push(children[i]);
    }
    while (stack.length > 0) {
      var current = stack.pop();
      if (isElementNode(current)) {
        out.push(current);
      }
      var kids = current.childNodes || [];
      for (var j = kids.length - 1; j >= 0; j--) {
        stack.push(kids[j]);
      }
    }
    return out;
  }

  function textOfNode(node) {
    if (!isNode(node)) {
      return '';
    }
    if (node.nodeType === NODE_TYPE.TEXT_NODE ||
        node.nodeType === NODE_TYPE.COMMENT_NODE) {
      return toStringValue(node.data);
    }
    if (node.nodeType === NODE_TYPE.DOCUMENT_NODE) {
      return '';
    }
    var out = '';
    walkNodes(node, function (current) {
      if (current !== node &&
          current.nodeType === NODE_TYPE.TEXT_NODE) {
        out += toStringValue(current.data);
      }
    });
    return out;
  }

  /* ================================================================
   * 三、事件物件
   * ================================================================ */

  var eventTimeOrigin = 0;
  if (typeof Date !== 'undefined' && Date.now) {
    eventTimeOrigin = Date.now();
  }

  function nowTimestamp() {
    if (typeof Date !== 'undefined' && Date.now) {
      return Date.now() - eventTimeOrigin;
    }
    return 0;
  }

  function defaultBubbles(type) {
    return !!BUBBLING_SET[type];
  }

  function defaultCancelable(type) {
    return !NON_CANCELABLE_SET[type];
  }

  function Event(type, init) {
    if (!(this instanceof Event)) {
      return new Event(type, init);
    }
    var options = init || {};
    this.type = toStringValue(type);
    this.bubbles = options.bubbles !== undefined
      ? !!options.bubbles
      : defaultBubbles(this.type);
    this.cancelable = options.cancelable !== undefined
      ? !!options.cancelable
      : defaultCancelable(this.type);
    this.composed = options.composed !== undefined
      ? !!options.composed
      : true;
    this.defaultPrevented = false;
    this.target = null;
    this.currentTarget = null;
    this.srcElement = null;
    this.eventPhase = EVENT_PHASE.NONE;
    this.timeStamp = nowTimestamp();
    this.isTrusted = false;
    this.returnValue = true;
    this.cancelBubble = false;
    this._path = [];
    this._stopPropagation = false;
    this._stopImmediatePropagation = false;
    this._dispatching = false;
    this._passive = false;
  }

  Event.NONE = EVENT_PHASE.NONE;
  Event.CAPTURING_PHASE = EVENT_PHASE.CAPTURING_PHASE;
  Event.AT_TARGET = EVENT_PHASE.AT_TARGET;
  Event.BUBBLING_PHASE = EVENT_PHASE.BUBBLING_PHASE;
  Event.prototype.NONE = EVENT_PHASE.NONE;
  Event.prototype.CAPTURING_PHASE = EVENT_PHASE.CAPTURING_PHASE;
  Event.prototype.AT_TARGET = EVENT_PHASE.AT_TARGET;
  Event.prototype.BUBBLING_PHASE = EVENT_PHASE.BUBBLING_PHASE;

  Event.prototype.preventDefault = function () {
    if (this._passive) {
      return;
    }
    this.defaultPrevented = true;
    this.returnValue = false;
  };

  Event.prototype.stopPropagation = function () {
    this._stopPropagation = true;
    this.cancelBubble = true;
  };

  Event.prototype.stopImmediatePropagation = function () {
    this._stopPropagation = true;
    this._stopImmediatePropagation = true;
    this.cancelBubble = true;
  };

  Event.prototype.composedPath = function () {
    return this._path ? this._path.slice() : [];
  };

  Event.prototype.initEvent = function (type, bubbles, cancelable) {
    if (this._dispatching) {
      return;
    }
    this.type = toStringValue(type);
    this.bubbles = !!bubbles;
    this.cancelable = !!cancelable;
    this.defaultPrevented = false;
    this.returnValue = true;
    this._stopPropagation = false;
    this._stopImmediatePropagation = false;
    this.cancelBubble = false;
  };

  function inheritEvent(Sub, initFn) {
    Sub.prototype = Object.create(Event.prototype);
    Sub.prototype.constructor = Sub;
    Sub.NONE = EVENT_PHASE.NONE;
    Sub.CAPTURING_PHASE = EVENT_PHASE.CAPTURING_PHASE;
    Sub.AT_TARGET = EVENT_PHASE.AT_TARGET;
    Sub.BUBBLING_PHASE = EVENT_PHASE.BUBBLING_PHASE;
    if (initFn) {
      Sub.prototype._initExtra = initFn;
    }
    return Sub;
  }

  function CustomEvent(type, init) {
    if (!(this instanceof CustomEvent)) {
      return new CustomEvent(type, init);
    }
    Event.call(this, type, init);
    this.detail = init && init.detail !== undefined ? init.detail : null;
  }
  inheritEvent(CustomEvent);
  CustomEvent.prototype.initCustomEvent = function (
    type, bubbles, cancelable, detail
  ) {
    this.initEvent(type, bubbles, cancelable);
    this.detail = detail === undefined ? null : detail;
  };

  function UIEvent(type, init) {
    if (!(this instanceof UIEvent)) {
      return new UIEvent(type, init);
    }
    Event.call(this, type, init);
    var options = init || {};
    this.view = options.view || null;
    this.detail = options.detail || 0;
    this.sourceCapabilities = null;
  }
  inheritEvent(UIEvent);

  function MouseEvent(type, init) {
    if (!(this instanceof MouseEvent)) {
      return new MouseEvent(type, init);
    }
    UIEvent.call(this, type, init);
    var options = init || {};
    this.screenX = options.screenX || 0;
    this.screenY = options.screenY || 0;
    this.clientX = options.clientX || 0;
    this.clientY = options.clientY || 0;
    this.pageX = options.pageX !== undefined ? options.pageX : this.clientX;
    this.pageY = options.pageY !== undefined ? options.pageY : this.clientY;
    this.offsetX = options.offsetX || 0;
    this.offsetY = options.offsetY || 0;
    this.movementX = options.movementX || 0;
    this.movementY = options.movementY || 0;
    this.ctrlKey = !!options.ctrlKey;
    this.shiftKey = !!options.shiftKey;
    this.altKey = !!options.altKey;
    this.metaKey = !!options.metaKey;
    this.button = options.button || 0;
    this.buttons = options.buttons || 0;
    this.relatedTarget = options.relatedTarget || null;
    this.region = options.region || null;
  }
  inheritEvent(MouseEvent);
  Object.setPrototypeOf(MouseEvent.prototype, UIEvent.prototype);
  MouseEvent.prototype.getModifierState = function (key) {
    var map = {
      Control: this.ctrlKey,
      Shift: this.shiftKey,
      Alt: this.altKey,
      Meta: this.metaKey
    };
    return !!map[key];
  };
  MouseEvent.prototype.initMouseEvent = function (
    type, bubbles, cancelable, view, detail,
    screenX, screenY, clientX, clientY,
    ctrlKey, altKey, shiftKey, metaKey, button, relatedTarget
  ) {
    this.initEvent(type, bubbles, cancelable);
    this.view = view || null;
    this.detail = detail || 0;
    this.screenX = screenX || 0;
    this.screenY = screenY || 0;
    this.clientX = clientX || 0;
    this.clientY = clientY || 0;
    this.pageX = this.clientX;
    this.pageY = this.clientY;
    this.ctrlKey = !!ctrlKey;
    this.altKey = !!altKey;
    this.shiftKey = !!shiftKey;
    this.metaKey = !!metaKey;
    this.button = button || 0;
    this.relatedTarget = relatedTarget || null;
  };

  function PointerEvent(type, init) {
    if (!(this instanceof PointerEvent)) {
      return new PointerEvent(type, init);
    }
    MouseEvent.call(this, type, init);
    var options = init || {};
    this.pointerId = options.pointerId || 1;
    this.width = options.width !== undefined ? options.width : 1;
    this.height = options.height !== undefined ? options.height : 1;
    this.pressure = options.pressure || 0;
    this.tangentialPressure = options.tangentialPressure || 0;
    this.tiltX = options.tiltX || 0;
    this.tiltY = options.tiltY || 0;
    this.twist = options.twist || 0;
    this.pointerType = options.pointerType || 'mouse';
    this.isPrimary = options.isPrimary !== undefined
      ? !!options.isPrimary
      : true;
  }
  inheritEvent(PointerEvent);
  Object.setPrototypeOf(PointerEvent.prototype, MouseEvent.prototype);
  PointerEvent.prototype.getCoalescedEvents = function () {
    return [];
  };
  PointerEvent.prototype.getPredictedEvents = function () {
    return [];
  };

  function WheelEvent(type, init) {
    if (!(this instanceof WheelEvent)) {
      return new WheelEvent(type, init);
    }
    MouseEvent.call(this, type, init);
    var options = init || {};
    this.deltaX = options.deltaX || 0;
    this.deltaY = options.deltaY || 0;
    this.deltaZ = options.deltaZ || 0;
    this.deltaMode = options.deltaMode || 0;
  }
  inheritEvent(WheelEvent);
  Object.setPrototypeOf(WheelEvent.prototype, MouseEvent.prototype);
  WheelEvent.DOM_DELTA_PIXEL = 0;
  WheelEvent.DOM_DELTA_LINE = 1;
  WheelEvent.DOM_DELTA_PAGE = 2;

  function KeyboardEvent(type, init) {
    if (!(this instanceof KeyboardEvent)) {
      return new KeyboardEvent(type, init);
    }
    UIEvent.call(this, type, init);
    var options = init || {};
    this.key = options.key !== undefined ? toStringValue(options.key) : '';
    this.code = options.code !== undefined ? toStringValue(options.code) : '';
    this.location = options.location || 0;
    this.ctrlKey = !!options.ctrlKey;
    this.shiftKey = !!options.shiftKey;
    this.altKey = !!options.altKey;
    this.metaKey = !!options.metaKey;
    this.repeat = !!options.repeat;
    this.isComposing = !!options.isComposing;
    this.charCode = options.charCode || 0;
    this.keyCode = options.keyCode || options.which || 0;
    this.which = options.which || this.keyCode;
  }
  inheritEvent(KeyboardEvent);
  Object.setPrototypeOf(KeyboardEvent.prototype, UIEvent.prototype);
  KeyboardEvent.DOM_KEY_LOCATION_STANDARD = 0;
  KeyboardEvent.DOM_KEY_LOCATION_LEFT = 1;
  KeyboardEvent.DOM_KEY_LOCATION_RIGHT = 2;
  KeyboardEvent.DOM_KEY_LOCATION_NUMPAD = 3;
  KeyboardEvent.prototype.getModifierState = function (key) {
    var map = {
      Control: this.ctrlKey,
      Shift: this.shiftKey,
      Alt: this.altKey,
      Meta: this.metaKey,
      CapsLock: false,
      NumLock: false,
      ScrollLock: false
    };
    return !!map[key];
  };

  function FocusEvent(type, init) {
    if (!(this instanceof FocusEvent)) {
      return new FocusEvent(type, init);
    }
    UIEvent.call(this, type, init);
    this.relatedTarget = init && init.relatedTarget
      ? init.relatedTarget
      : null;
  }
  inheritEvent(FocusEvent);
  Object.setPrototypeOf(FocusEvent.prototype, UIEvent.prototype);

  function InputEvent(type, init) {
    if (!(this instanceof InputEvent)) {
      return new InputEvent(type, init);
    }
    UIEvent.call(this, type, init);
    var options = init || {};
    this.data = options.data !== undefined ? options.data : null;
    this.inputType = options.inputType || '';
    this.isComposing = !!options.isComposing;
    this.dataTransfer = options.dataTransfer || null;
  }
  inheritEvent(InputEvent);
  Object.setPrototypeOf(InputEvent.prototype, UIEvent.prototype);
  InputEvent.prototype.getTargetRanges = function () {
    return [];
  };

  function CompositionEvent(type, init) {
    if (!(this instanceof CompositionEvent)) {
      return new CompositionEvent(type, init);
    }
    UIEvent.call(this, type, init);
    this.data = init && init.data !== undefined
      ? toStringValue(init.data)
      : '';
  }
  inheritEvent(CompositionEvent);
  Object.setPrototypeOf(CompositionEvent.prototype, UIEvent.prototype);

  function DragEvent(type, init) {
    if (!(this instanceof DragEvent)) {
      return new DragEvent(type, init);
    }
    MouseEvent.call(this, type, init);
    this.dataTransfer = init && init.dataTransfer
      ? init.dataTransfer
      : createDataTransfer();
  }
  inheritEvent(DragEvent);
  Object.setPrototypeOf(DragEvent.prototype, MouseEvent.prototype);

  function ClipboardEvent(type, init) {
    if (!(this instanceof ClipboardEvent)) {
      return new ClipboardEvent(type, init);
    }
    Event.call(this, type, init);
    this.clipboardData = init && init.clipboardData
      ? init.clipboardData
      : createDataTransfer();
  }
  inheritEvent(ClipboardEvent);

  function TouchEvent(type, init) {
    if (!(this instanceof TouchEvent)) {
      return new TouchEvent(type, init);
    }
    UIEvent.call(this, type, init);
    var options = init || {};
    this.touches = options.touches || [];
    this.targetTouches = options.targetTouches || [];
    this.changedTouches = options.changedTouches || [];
    this.ctrlKey = !!options.ctrlKey;
    this.shiftKey = !!options.shiftKey;
    this.altKey = !!options.altKey;
    this.metaKey = !!options.metaKey;
  }
  inheritEvent(TouchEvent);
  Object.setPrototypeOf(TouchEvent.prototype, UIEvent.prototype);

  function MessageEvent(type, init) {
    if (!(this instanceof MessageEvent)) {
      return new MessageEvent(type, init);
    }
    Event.call(this, type, init);
    var options = init || {};
    this.data = options.data !== undefined ? options.data : null;
    this.origin = options.origin || '';
    this.lastEventId = options.lastEventId || '';
    this.source = options.source || null;
    this.ports = options.ports || [];
  }
  inheritEvent(MessageEvent);

  function ErrorEvent(type, init) {
    if (!(this instanceof ErrorEvent)) {
      return new ErrorEvent(type, init);
    }
    Event.call(this, type, init);
    var options = init || {};
    this.message = options.message || '';
    this.filename = options.filename || '';
    this.lineno = options.lineno || 0;
    this.colno = options.colno || 0;
    this.error = options.error || null;
  }
  inheritEvent(ErrorEvent);

  function ProgressEvent(type, init) {
    if (!(this instanceof ProgressEvent)) {
      return new ProgressEvent(type, init);
    }
    Event.call(this, type, init);
    var options = init || {};
    this.lengthComputable = !!options.lengthComputable;
    this.loaded = options.loaded || 0;
    this.total = options.total || 0;
  }
  inheritEvent(ProgressEvent);

  function SubmitEvent(type, init) {
    if (!(this instanceof SubmitEvent)) {
      return new SubmitEvent(type, init);
    }
    Event.call(this, type, init);
    this.submitter = init && init.submitter ? init.submitter : null;
  }
  inheritEvent(SubmitEvent);

  function FormDataEvent(type, init) {
    if (!(this instanceof FormDataEvent)) {
      return new FormDataEvent(type, init);
    }
    Event.call(this, type, init);
    this.formData = init && init.formData ? init.formData : null;
  }
  inheritEvent(FormDataEvent);

  function AnimationEvent(type, init) {
    if (!(this instanceof AnimationEvent)) {
      return new AnimationEvent(type, init);
    }
    Event.call(this, type, init);
    var options = init || {};
    this.animationName = options.animationName || '';
    this.elapsedTime = options.elapsedTime || 0;
    this.pseudoElement = options.pseudoElement || '';
  }
  inheritEvent(AnimationEvent);

  function TransitionEvent(type, init) {
    if (!(this instanceof TransitionEvent)) {
      return new TransitionEvent(type, init);
    }
    Event.call(this, type, init);
    var options = init || {};
    this.propertyName = options.propertyName || '';
    this.elapsedTime = options.elapsedTime || 0;
    this.pseudoElement = options.pseudoElement || '';
  }
  inheritEvent(TransitionEvent);

  function createDataTransfer() {
    var store = {};
    var transfer = {
      dropEffect: 'none',
      effectAllowed: 'uninitialized',
      types: [],
      files: [],
      items: [],
      setData: function (format, data) {
        var key = toStringValue(format).toLowerCase();
        if (!hasOwn(store, key)) {
          transfer.types.push(key);
        }
        store[key] = toStringValue(data);
      },
      getData: function (format) {
        var key = toStringValue(format).toLowerCase();
        return hasOwn(store, key) ? store[key] : '';
      },
      clearData: function (format) {
        if (format === undefined) {
          store = {};
          transfer.types = [];
          return;
        }
        var key = toStringValue(format).toLowerCase();
        delete store[key];
        var index = transfer.types.indexOf(key);
        if (index !== -1) {
          transfer.types.splice(index, 1);
        }
      },
      setDragImage: function () {}
    };
    return transfer;
  }

  var EVENT_CONSTRUCTORS = {
    click: MouseEvent,
    dblclick: MouseEvent,
    auxclick: MouseEvent,
    contextmenu: MouseEvent,
    mousedown: MouseEvent,
    mouseup: MouseEvent,
    mousemove: MouseEvent,
    mouseover: MouseEvent,
    mouseout: MouseEvent,
    mouseenter: MouseEvent,
    mouseleave: MouseEvent,
    pointerdown: PointerEvent,
    pointerup: PointerEvent,
    pointermove: PointerEvent,
    pointerover: PointerEvent,
    pointerout: PointerEvent,
    pointerenter: PointerEvent,
    pointerleave: PointerEvent,
    pointercancel: PointerEvent,
    wheel: WheelEvent,
    keydown: KeyboardEvent,
    keyup: KeyboardEvent,
    keypress: KeyboardEvent,
    focus: FocusEvent,
    blur: FocusEvent,
    focusin: FocusEvent,
    focusout: FocusEvent,
    input: InputEvent,
    beforeinput: InputEvent,
    compositionstart: CompositionEvent,
    compositionupdate: CompositionEvent,
    compositionend: CompositionEvent,
    dragstart: DragEvent,
    drag: DragEvent,
    dragenter: DragEvent,
    dragover: DragEvent,
    dragleave: DragEvent,
    drop: DragEvent,
    dragend: DragEvent,
    copy: ClipboardEvent,
    cut: ClipboardEvent,
    paste: ClipboardEvent,
    touchstart: TouchEvent,
    touchmove: TouchEvent,
    touchend: TouchEvent,
    touchcancel: TouchEvent,
    message: MessageEvent,
    error: ErrorEvent,
    loadstart: ProgressEvent,
    progress: ProgressEvent,
    loadend: ProgressEvent,
    submit: SubmitEvent,
    formdata: FormDataEvent,
    animationstart: AnimationEvent,
    animationiteration: AnimationEvent,
    animationend: AnimationEvent,
    animationcancel: AnimationEvent,
    transitionrun: TransitionEvent,
    transitionstart: TransitionEvent,
    transitionend: TransitionEvent,
    transitioncancel: TransitionEvent
  };

  var LEGACY_EVENT_INTERFACES = {
    Event: Event,
    Events: Event,
    HTMLEvents: Event,
    CustomEvent: CustomEvent,
    UIEvent: UIEvent,
    UIEvents: UIEvent,
    MouseEvent: MouseEvent,
    MouseEvents: MouseEvent,
    KeyboardEvent: KeyboardEvent,
    KeyEvents: KeyboardEvent,
    FocusEvent: FocusEvent,
    InputEvent: InputEvent,
    PointerEvent: PointerEvent,
    WheelEvent: WheelEvent,
    TouchEvent: TouchEvent,
    MessageEvent: MessageEvent,
    ProgressEvent: ProgressEvent
  };

  function createEvent(type, init) {
    var name = toStringValue(type);
    if (hasOwn(LEGACY_EVENT_INTERFACES, name) &&
        (init === undefined || init === null)) {
      var Legacy = LEGACY_EVENT_INTERFACES[name];
      return new Legacy('');
    }
    var Ctor = EVENT_CONSTRUCTORS[name];
    if (Ctor) {
      return new Ctor(name, init || {});
    }
    if (init && hasOwn(init, 'detail')) {
      return new CustomEvent(name, init);
    }
    return new Event(name, init || {});
  }

  /* ================================================================
   * 四、inline style（CSSStyleDeclaration）
   * ================================================================ */

  // 可展開的四邊簡寫：簡寫 -> [上, 右, 下, 左]（或對應四個長寫）。
  var BOX_SHORTHANDS = {
    margin: [
      'margin-top', 'margin-right', 'margin-bottom', 'margin-left'
    ],
    padding: [
      'padding-top', 'padding-right', 'padding-bottom', 'padding-left'
    ],
    inset: ['top', 'right', 'bottom', 'left'],
    'border-width': [
      'border-top-width', 'border-right-width',
      'border-bottom-width', 'border-left-width'
    ],
    'border-style': [
      'border-top-style', 'border-right-style',
      'border-bottom-style', 'border-left-style'
    ],
    'border-color': [
      'border-top-color', 'border-right-color',
      'border-bottom-color', 'border-left-color'
    ],
    'border-radius': [
      'border-top-left-radius', 'border-top-right-radius',
      'border-bottom-right-radius', 'border-bottom-left-radius'
    ],
    'scroll-margin': [
      'scroll-margin-top', 'scroll-margin-right',
      'scroll-margin-bottom', 'scroll-margin-left'
    ],
    'scroll-padding': [
      'scroll-padding-top', 'scroll-padding-right',
      'scroll-padding-bottom', 'scroll-padding-left'
    ]
  };

  // 雙值簡寫：簡寫 -> [第一值長寫, 第二值長寫]。
  var PAIR_SHORTHANDS = {
    overflow: ['overflow-x', 'overflow-y'],
    gap: ['row-gap', 'column-gap'],
    'grid-gap': ['grid-row-gap', 'grid-column-gap'],
    'inset-block': ['inset-block-start', 'inset-block-end'],
    'inset-inline': ['inset-inline-start', 'inset-inline-end'],
    'margin-block': ['margin-block-start', 'margin-block-end'],
    'margin-inline': ['margin-inline-start', 'margin-inline-end'],
    'padding-block': ['padding-block-start', 'padding-block-end'],
    'padding-inline': ['padding-inline-start', 'padding-inline-end'],
    'border-block-width': [
      'border-block-start-width', 'border-block-end-width'
    ],
    'border-block-style': [
      'border-block-start-style', 'border-block-end-style'
    ],
    'border-block-color': [
      'border-block-start-color', 'border-block-end-color'
    ],
    'border-inline-width': [
      'border-inline-start-width', 'border-inline-end-width'
    ],
    'border-inline-style': [
      'border-inline-start-style', 'border-inline-end-style'
    ],
    'border-inline-color': [
      'border-inline-start-color', 'border-inline-end-color'
    ],
    'overscroll-behavior': [
      'overscroll-behavior-x', 'overscroll-behavior-y'
    ],
    'place-content': ['align-content', 'justify-content'],
    'place-items': ['align-items', 'justify-items'],
    'place-self': ['align-self', 'justify-self']
  };

  var BORDER_SIDES = ['top', 'right', 'bottom', 'left'];
  var BORDER_WIDTH_KEYWORDS = {
    thin: true,
    medium: true,
    thick: true
  };
  var BORDER_STYLE_KEYWORDS = {
    none: true,
    hidden: true,
    dotted: true,
    dashed: true,
    solid: true,
    double: true,
    groove: true,
    ridge: true,
    inset: true,
    outset: true
  };
  var FONT_STYLE_KEYWORDS = {
    italic: true,
    oblique: true
  };
  var FONT_WEIGHT_KEYWORDS = {
    bold: true,
    bolder: true,
    lighter: true,
    '100': true,
    '200': true,
    '300': true,
    '400': true,
    '500': true,
    '600': true,
    '700': true,
    '800': true,
    '900': true
  };
  var FONT_SIZE_KEYWORDS = {
    'xx-small': true,
    'x-small': true,
    small: true,
    medium: true,
    large: true,
    'x-large': true,
    'xx-large': true,
    smaller: true,
    larger: true
  };
  var BACKGROUND_REPEAT_KEYWORDS = {
    repeat: true,
    'repeat-x': true,
    'repeat-y': true,
    'no-repeat': true,
    space: true,
    round: true
  };
  var BACKGROUND_ATTACHMENT_KEYWORDS = {
    scroll: true,
    fixed: true,
    local: true
  };
  var BACKGROUND_POSITION_KEYWORDS = {
    left: true,
    right: true,
    top: true,
    bottom: true,
    center: true
  };
  var LIST_STYLE_TYPE_KEYWORDS = {
    disc: true,
    circle: true,
    square: true,
    decimal: true,
    'decimal-leading-zero': true,
    'lower-roman': true,
    'upper-roman': true,
    'lower-alpha': true,
    'upper-alpha': true,
    'lower-latin': true,
    'upper-latin': true,
    none: true,
    armenian: true,
    georgian: true,
    'cjk-ideographic': true,
    'hiragana': true,
    'katakana': true
  };
  var TEXT_DECORATION_LINE_KEYWORDS = {
    underline: true,
    overline: true,
    'line-through': true,
    blink: true,
    none: true
  };
  var TEXT_DECORATION_STYLE_KEYWORDS = {
    solid: true,
    double: true,
    dotted: true,
    dashed: true,
    wavy: true
  };
  var FLEX_DIRECTION_KEYWORDS = {
    row: true,
    'row-reverse': true,
    column: true,
    'column-reverse': true
  };
  var FLEX_WRAP_KEYWORDS = {
    nowrap: true,
    wrap: true,
    'wrap-reverse': true
  };

  function stripCssComments(text) {
    var out = '';
    var quote = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      var next = text.charAt(i + 1);
      if (quote) {
        out += ch;
        if (ch === quote && text.charAt(i - 1) !== '\\') {
          quote = '';
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        out += ch;
        continue;
      }
      if (ch === '/' && next === '*') {
        var end = text.indexOf('*/', i + 2);
        if (end === -1) {
          break;
        }
        i = end + 1;
        out += ' ';
        continue;
      }
      out += ch;
    }
    return out;
  }

  function splitDeclarations(text) {
    var clean = stripCssComments(toStringValue(text));
    var parts = [];
    var depth = 0;
    var quote = '';
    var current = '';
    for (var i = 0; i < clean.length; i++) {
      var ch = clean.charAt(i);
      if (quote) {
        current += ch;
        if (ch === quote && clean.charAt(i - 1) !== '\\') {
          quote = '';
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        current += ch;
        continue;
      }
      if (ch === '(' || ch === '[' || ch === '{') {
        depth++;
      }
      if (ch === ')' || ch === ']' || ch === '}') {
        depth = Math.max(0, depth - 1);
      }
      if (ch === ';' && depth === 0) {
        if (trimString(current) !== '') {
          parts.push(current);
        }
        current = '';
        continue;
      }
      current += ch;
    }
    if (trimString(current) !== '') {
      parts.push(current);
    }
    return parts;
  }

  function parseDeclaration(part) {
    var depth = 0;
    var quote = '';
    var colon = -1;
    for (var i = 0; i < part.length; i++) {
      var ch = part.charAt(i);
      if (quote) {
        if (ch === quote && part.charAt(i - 1) !== '\\') {
          quote = '';
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === '(' || ch === '[') {
        depth++;
      }
      if (ch === ')' || ch === ']') {
        depth = Math.max(0, depth - 1);
      }
      if (ch === ':' && depth === 0) {
        colon = i;
        break;
      }
    }
    if (colon === -1) {
      return null;
    }
    var property = trimString(part.slice(0, colon)).toLowerCase();
    var value = trimString(part.slice(colon + 1));
    if (!property) {
      return null;
    }
    if (property.indexOf('--') !== 0) {
      property = property.replace(/\s+/g, '');
    }
    var important = false;
    var importantMatch = /!\s*important\s*$/i.exec(value);
    if (importantMatch) {
      important = true;
      value = trimString(value.slice(0, importantMatch.index));
    }
    if (value === '' && property.indexOf('--') !== 0) {
      return null;
    }
    return {
      property: property,
      value: value,
      important: important
    };
  }

  function parseStyleText(text) {
    var decls = [];
    var parts = splitDeclarations(text);
    for (var i = 0; i < parts.length; i++) {
      var decl = parseDeclaration(parts[i]);
      if (decl) {
        setDeclInList(decls, decl.property, decl.value, decl.important);
      }
    }
    return decls;
  }

  function findDeclIndex(decls, property) {
    for (var i = 0; i < decls.length; i++) {
      if (decls[i].property === property) {
        return i;
      }
    }
    return -1;
  }

  function setDeclInList(decls, property, value, important) {
    var expanded = expandShorthand(property, value);
    for (var i = 0; i < expanded.length; i++) {
      var item = expanded[i];
      var index = findDeclIndex(decls, item.property);
      if (index === -1) {
        decls.push({
          property: item.property,
          value: item.value,
          important: !!important
        });
      } else {
        decls[index].value = item.value;
        decls[index].important = !!important;
      }
    }
  }

  function removeDeclFromList(decls, property) {
    var targets = shorthandLonghands(property);
    var removed = '';
    for (var i = 0; i < targets.length; i++) {
      var index = findDeclIndex(decls, targets[i]);
      if (index !== -1) {
        if (targets.length === 1) {
          removed = decls[index].value;
        }
        decls.splice(index, 1);
      }
    }
    return removed;
  }

  function shorthandLonghands(property) {
    if (hasOwn(BOX_SHORTHANDS, property)) {
      return BOX_SHORTHANDS[property].slice();
    }
    if (hasOwn(PAIR_SHORTHANDS, property)) {
      return PAIR_SHORTHANDS[property].slice();
    }
    if (property === 'border') {
      var all = [];
      for (var i = 0; i < BORDER_SIDES.length; i++) {
        all.push('border-' + BORDER_SIDES[i] + '-width');
        all.push('border-' + BORDER_SIDES[i] + '-style');
        all.push('border-' + BORDER_SIDES[i] + '-color');
      }
      return all;
    }
    if (property === 'border-top' || property === 'border-right' ||
        property === 'border-bottom' || property === 'border-left') {
      return [
        property + '-width',
        property + '-style',
        property + '-color'
      ];
    }
    if (property === 'outline') {
      return ['outline-width', 'outline-style', 'outline-color'];
    }
    if (property === 'background') {
      return [
        'background-color',
        'background-image',
        'background-repeat',
        'background-position',
        'background-size',
        'background-attachment'
      ];
    }
    if (property === 'font') {
      return [
        'font-style',
        'font-variant',
        'font-weight',
        'font-size',
        'line-height',
        'font-family'
      ];
    }
    if (property === 'flex') {
      return ['flex-grow', 'flex-shrink', 'flex-basis'];
    }
    if (property === 'flex-flow') {
      return ['flex-direction', 'flex-wrap'];
    }
    if (property === 'list-style') {
      return ['list-style-type', 'list-style-position', 'list-style-image'];
    }
    if (property === 'text-decoration') {
      return [
        'text-decoration-line',
        'text-decoration-style',
        'text-decoration-color',
        'text-decoration-thickness'
      ];
    }
    if (property === 'columns') {
      return ['column-width', 'column-count'];
    }
    if (property === 'column-rule') {
      return ['column-rule-width', 'column-rule-style', 'column-rule-color'];
    }
    return [property];
  }

  function isShorthandProperty(property) {
    return shorthandLonghands(property).length > 1 ||
      property === 'background' ||
      property === 'font';
  }

  function expandBoxValues(tokens) {
    if (tokens.length === 1) {
      return [tokens[0], tokens[0], tokens[0], tokens[0]];
    }
    if (tokens.length === 2) {
      return [tokens[0], tokens[1], tokens[0], tokens[1]];
    }
    if (tokens.length === 3) {
      return [tokens[0], tokens[1], tokens[2], tokens[1]];
    }
    return [tokens[0], tokens[1], tokens[2], tokens[3]];
  }

  function collapseBoxValues(values) {
    var top = values[0];
    var right = values[1];
    var bottom = values[2];
    var left = values[3];
    if (top === right && right === bottom && bottom === left) {
      return top;
    }
    if (top === bottom && right === left) {
      return top + ' ' + right;
    }
    if (right === left) {
      return top + ' ' + right + ' ' + bottom;
    }
    return top + ' ' + right + ' ' + bottom + ' ' + left;
  }

  function parseBorderTokens(value) {
    var tokens = splitCssTokens(value);
    var result = {
      width: '',
      style: '',
      color: ''
    };
    var colorTokens = [];
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      var lower = token.toLowerCase();
      if (!result.width &&
          (BORDER_WIDTH_KEYWORDS[lower] ||
           /^-?[0-9.]+(px|em|rem|pt|pc|cm|mm|in|%|vw|vh)?$/.test(lower))) {
        result.width = token;
      } else if (!result.style && BORDER_STYLE_KEYWORDS[lower]) {
        result.style = token;
      } else {
        colorTokens.push(token);
      }
    }
    result.color = colorTokens.join(' ');
    return result;
  }

  function expandShorthand(property, value) {
    var text = trimString(value);
    if (hasOwn(BOX_SHORTHANDS, property)) {
      var longhands = BOX_SHORTHANDS[property];
      if (property === 'border-radius' && text.indexOf('/') !== -1) {
        return [{ property: property, value: text }];
      }
      var values = expandBoxValues(splitCssTokens(text));
      var out = [];
      for (var i = 0; i < longhands.length; i++) {
        out.push({ property: longhands[i], value: values[i] });
      }
      return out;
    }
    if (hasOwn(PAIR_SHORTHANDS, property)) {
      var pair = PAIR_SHORTHANDS[property];
      var pairTokens = splitCssTokens(text);
      return [
        { property: pair[0], value: pairTokens[0] || '' },
        {
          property: pair[1],
          value: pairTokens.length > 1 ? pairTokens[1] : pairTokens[0] || ''
        }
      ];
    }
    if (property === 'border' || property === 'border-top' ||
        property === 'border-right' || property === 'border-bottom' ||
        property === 'border-left' || property === 'outline' ||
        property === 'column-rule') {
      var parsed = parseBorderTokens(text);
      var sides = property === 'border' ? BORDER_SIDES : [null];
      var borderOut = [];
      for (var s = 0; s < sides.length; s++) {
        var prefix = property === 'border'
          ? 'border-' + sides[s]
          : property;
        if (parsed.width) {
          borderOut.push({
            property: prefix + '-width',
            value: parsed.width
          });
        }
        if (parsed.style) {
          borderOut.push({
            property: prefix + '-style',
            value: parsed.style
          });
        }
        if (parsed.color) {
          borderOut.push({
            property: prefix + '-color',
            value: parsed.color
          });
        }
        if (!parsed.width && !parsed.style && !parsed.color) {
          borderOut.push({ property: property, value: text });
        }
      }
      return borderOut;
    }
    if (property === 'background') {
      return expandBackgroundShorthand(text);
    }
    if (property === 'font') {
      return expandFontShorthand(text);
    }
    if (property === 'flex') {
      return expandFlexShorthand(text);
    }
    if (property === 'flex-flow') {
      var flowTokens = splitCssTokens(text);
      var flowOut = [];
      for (var f = 0; f < flowTokens.length; f++) {
        var flowLower = flowTokens[f].toLowerCase();
        if (FLEX_DIRECTION_KEYWORDS[flowLower]) {
          flowOut.push({
            property: 'flex-direction',
            value: flowTokens[f]
          });
        } else if (FLEX_WRAP_KEYWORDS[flowLower]) {
          flowOut.push({ property: 'flex-wrap', value: flowTokens[f] });
        }
      }
      return flowOut.length > 0
        ? flowOut
        : [{ property: property, value: text }];
    }
    if (property === 'list-style') {
      return expandListStyleShorthand(text);
    }
    if (property === 'text-decoration') {
      return expandTextDecorationShorthand(text);
    }
    if (property === 'columns') {
      var colTokens = splitCssTokens(text);
      var colOut = [];
      for (var c = 0; c < colTokens.length; c++) {
        if (/^[0-9]+$/.test(colTokens[c])) {
          colOut.push({ property: 'column-count', value: colTokens[c] });
        } else {
          colOut.push({ property: 'column-width', value: colTokens[c] });
        }
      }
      return colOut.length > 0
        ? colOut
        : [{ property: property, value: text }];
    }
    return [{ property: property, value: text }];
  }

  function expandBackgroundShorthand(text) {
    var layers = splitCssList(text);
    if (layers.length !== 1) {
      return [{ property: 'background', value: text }];
    }
    var tokens = splitCssTokens(text);
    var result = [];
    var position = [];
    var size = [];
    var inSize = false;
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      var lower = token.toLowerCase();
      if (token === '/') {
        inSize = true;
        continue;
      }
      if (token.indexOf('/') !== -1 && token.indexOf('url(') !== 0 &&
          token.indexOf('(') === -1) {
        var slashParts = token.split('/');
        if (slashParts[0]) {
          position.push(slashParts[0]);
        }
        if (slashParts[1]) {
          size.push(slashParts[1]);
        }
        inSize = true;
        continue;
      }
      if (inSize && size.length < 2 &&
          (lower === 'cover' || lower === 'contain' ||
           lower === 'auto' || /^-?[0-9.]+/.test(lower))) {
        size.push(token);
        continue;
      }
      inSize = false;
      if (/^url\(/i.test(token) || /gradient\(/i.test(token) ||
          lower === 'none') {
        result.push({ property: 'background-image', value: token });
      } else if (BACKGROUND_REPEAT_KEYWORDS[lower]) {
        result.push({ property: 'background-repeat', value: token });
      } else if (BACKGROUND_ATTACHMENT_KEYWORDS[lower]) {
        result.push({ property: 'background-attachment', value: token });
      } else if (isColorValue(token)) {
        result.push({ property: 'background-color', value: token });
      } else if (BACKGROUND_POSITION_KEYWORDS[lower] ||
                 /^-?[0-9.]+(px|em|rem|%|vw|vh)?$/.test(lower)) {
        position.push(token);
      } else {
        result.push({ property: 'background', value: text });
        return result;
      }
    }
    if (position.length > 0) {
      result.push({
        property: 'background-position',
        value: position.join(' ')
      });
    }
    if (size.length > 0) {
      result.push({ property: 'background-size', value: size.join(' ') });
    }
    return result.length > 0
      ? result
      : [{ property: 'background', value: text }];
  }

  function expandFontShorthand(text) {
    var lower = text.toLowerCase();
    if (lower === 'inherit' || lower === 'initial' || lower === 'unset' ||
        lower === 'caption' || lower === 'icon' || lower === 'menu' ||
        lower === 'message-box' || lower === 'small-caption' ||
        lower === 'status-bar') {
      return [{ property: 'font', value: text }];
    }
    var tokens = splitCssTokens(text);
    var result = [];
    var index = 0;
    while (index < tokens.length) {
      var token = tokens[index];
      var tokenLower = token.toLowerCase();
      if (FONT_STYLE_KEYWORDS[tokenLower]) {
        result.push({ property: 'font-style', value: token });
        index++;
      } else if (tokenLower === 'small-caps') {
        result.push({ property: 'font-variant', value: token });
        index++;
      } else if (FONT_WEIGHT_KEYWORDS[tokenLower]) {
        result.push({ property: 'font-weight', value: token });
        index++;
      } else if (tokenLower === 'normal') {
        index++;
      } else {
        break;
      }
    }
    if (index >= tokens.length) {
      return [{ property: 'font', value: text }];
    }
    var sizeToken = tokens[index];
    var sizeParts = sizeToken.split('/');
    var sizeValue = sizeParts[0];
    if (!FONT_SIZE_KEYWORDS[sizeValue.toLowerCase()] &&
        !/^-?[0-9.]+(px|em|rem|pt|pc|cm|mm|in|%|vw|vh|ex|ch)$/i
          .test(sizeValue)) {
      return [{ property: 'font', value: text }];
    }
    result.push({ property: 'font-size', value: sizeValue });
    if (sizeParts.length > 1 && sizeParts[1]) {
      result.push({ property: 'line-height', value: sizeParts[1] });
    }
    index++;
    if (index < tokens.length && tokens[index] === '/') {
      if (tokens[index + 1]) {
        result.push({
          property: 'line-height',
          value: tokens[index + 1]
        });
      }
      index += 2;
    }
    var family = tokens.slice(index).join(' ');
    if (family) {
      result.push({ property: 'font-family', value: family });
    }
    return result;
  }

  function expandFlexShorthand(text) {
    var lower = text.toLowerCase();
    if (lower === 'none') {
      return [
        { property: 'flex-grow', value: '0' },
        { property: 'flex-shrink', value: '0' },
        { property: 'flex-basis', value: 'auto' }
      ];
    }
    if (lower === 'auto') {
      return [
        { property: 'flex-grow', value: '1' },
        { property: 'flex-shrink', value: '1' },
        { property: 'flex-basis', value: 'auto' }
      ];
    }
    if (lower === 'initial') {
      return [
        { property: 'flex-grow', value: '0' },
        { property: 'flex-shrink', value: '1' },
        { property: 'flex-basis', value: 'auto' }
      ];
    }
    var tokens = splitCssTokens(text);
    var numbers = [];
    var basis = '';
    for (var i = 0; i < tokens.length; i++) {
      if (/^-?[0-9.]+$/.test(tokens[i]) && numbers.length < 2) {
        numbers.push(tokens[i]);
      } else {
        basis = tokens[i];
      }
    }
    var result = [];
    if (numbers.length > 0) {
      result.push({ property: 'flex-grow', value: numbers[0] });
    }
    result.push({
      property: 'flex-shrink',
      value: numbers.length > 1 ? numbers[1] : '1'
    });
    result.push({
      property: 'flex-basis',
      value: basis || (numbers.length > 0 ? '0%' : 'auto')
    });
    return result;
  }

  function expandListStyleShorthand(text) {
    var tokens = splitCssTokens(text);
    var result = [];
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      var lower = token.toLowerCase();
      if (lower === 'inside' || lower === 'outside') {
        result.push({ property: 'list-style-position', value: token });
      } else if (/^url\(/i.test(token)) {
        result.push({ property: 'list-style-image', value: token });
      } else if (LIST_STYLE_TYPE_KEYWORDS[lower] ||
                 /^["']/.test(token)) {
        result.push({ property: 'list-style-type', value: token });
      } else {
        return [{ property: 'list-style', value: text }];
      }
    }
    return result.length > 0
      ? result
      : [{ property: 'list-style', value: text }];
  }

  function expandTextDecorationShorthand(text) {
    var tokens = splitCssTokens(text);
    var lines = [];
    var result = [];
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      var lower = token.toLowerCase();
      if (TEXT_DECORATION_LINE_KEYWORDS[lower]) {
        lines.push(token);
      } else if (TEXT_DECORATION_STYLE_KEYWORDS[lower]) {
        result.push({
          property: 'text-decoration-style',
          value: token
        });
      } else if (isColorValue(token)) {
        result.push({
          property: 'text-decoration-color',
          value: token
        });
      } else if (/^-?[0-9.]+/.test(token) || lower === 'auto' ||
                 lower === 'from-font') {
        result.push({
          property: 'text-decoration-thickness',
          value: token
        });
      } else {
        return [{ property: 'text-decoration', value: text }];
      }
    }
    if (lines.length > 0) {
      result.unshift({
        property: 'text-decoration-line',
        value: lines.join(' ')
      });
    }
    return result.length > 0
      ? result
      : [{ property: 'text-decoration', value: text }];
  }

  function getDeclValue(decls, property) {
    var index = findDeclIndex(decls, property);
    return index === -1 ? '' : decls[index].value;
  }

  function composeShorthandValue(decls, property) {
    var direct = getDeclValue(decls, property);
    if (direct !== '') {
      return direct;
    }
    if (hasOwn(BOX_SHORTHANDS, property)) {
      var longhands = BOX_SHORTHANDS[property];
      var values = [];
      for (var i = 0; i < longhands.length; i++) {
        var value = getDeclValue(decls, longhands[i]);
        if (value === '') {
          return '';
        }
        values.push(value);
      }
      return collapseBoxValues(values);
    }
    if (hasOwn(PAIR_SHORTHANDS, property)) {
      var pair = PAIR_SHORTHANDS[property];
      var first = getDeclValue(decls, pair[0]);
      var second = getDeclValue(decls, pair[1]);
      if (first === '' && second === '') {
        return '';
      }
      if (first === second || second === '') {
        return first;
      }
      if (first === '') {
        return second;
      }
      return first + ' ' + second;
    }
    if (property === 'border' || property === 'border-top' ||
        property === 'border-right' || property === 'border-bottom' ||
        property === 'border-left' || property === 'outline' ||
        property === 'column-rule') {
      var prefix = property === 'border' ? 'border-top' : property;
      var width = getDeclValue(decls, prefix + '-width');
      var style = getDeclValue(decls, prefix + '-style');
      var color = getDeclValue(decls, prefix + '-color');
      if (property === 'border') {
        for (var s = 0; s < BORDER_SIDES.length; s++) {
          var side = 'border-' + BORDER_SIDES[s];
          if (getDeclValue(decls, side + '-width') !== width ||
              getDeclValue(decls, side + '-style') !== style ||
              getDeclValue(decls, side + '-color') !== color) {
            return '';
          }
        }
      }
      var parts = [];
      if (width) {
        parts.push(width);
      }
      if (style) {
        parts.push(style);
      }
      if (color) {
        parts.push(color);
      }
      return parts.join(' ');
    }
    if (property === 'background') {
      var bgParts = [];
      var bgColor = getDeclValue(decls, 'background-color');
      var bgImage = getDeclValue(decls, 'background-image');
      var bgRepeat = getDeclValue(decls, 'background-repeat');
      var bgPosition = getDeclValue(decls, 'background-position');
      var bgSize = getDeclValue(decls, 'background-size');
      var bgAttachment = getDeclValue(decls, 'background-attachment');
      if (bgColor) {
        bgParts.push(bgColor);
      }
      if (bgImage) {
        bgParts.push(bgImage);
      }
      if (bgRepeat) {
        bgParts.push(bgRepeat);
      }
      if (bgPosition) {
        bgParts.push(bgSize ? bgPosition + ' / ' + bgSize : bgPosition);
      } else if (bgSize) {
        bgParts.push('0% 0% / ' + bgSize);
      }
      if (bgAttachment) {
        bgParts.push(bgAttachment);
      }
      return bgParts.join(' ');
    }
    if (property === 'font') {
      var fontSize = getDeclValue(decls, 'font-size');
      var fontFamily = getDeclValue(decls, 'font-family');
      if (!fontSize || !fontFamily) {
        return '';
      }
      var fontParts = [];
      var fontStyle = getDeclValue(decls, 'font-style');
      var fontVariant = getDeclValue(decls, 'font-variant');
      var fontWeight = getDeclValue(decls, 'font-weight');
      var lineHeight = getDeclValue(decls, 'line-height');
      if (fontStyle) {
        fontParts.push(fontStyle);
      }
      if (fontVariant) {
        fontParts.push(fontVariant);
      }
      if (fontWeight) {
        fontParts.push(fontWeight);
      }
      fontParts.push(lineHeight ? fontSize + '/' + lineHeight : fontSize);
      fontParts.push(fontFamily);
      return fontParts.join(' ');
    }
    if (property === 'flex') {
      var grow = getDeclValue(decls, 'flex-grow');
      var shrink = getDeclValue(decls, 'flex-shrink');
      var basis = getDeclValue(decls, 'flex-basis');
      if (grow === '' && shrink === '' && basis === '') {
        return '';
      }
      return [grow || '0', shrink || '1', basis || 'auto'].join(' ');
    }
    if (property === 'flex-flow') {
      var direction = getDeclValue(decls, 'flex-direction');
      var wrap = getDeclValue(decls, 'flex-wrap');
      return trimString(direction + ' ' + wrap);
    }
    if (property === 'list-style') {
      var listParts = [];
      var listType = getDeclValue(decls, 'list-style-type');
      var listPosition = getDeclValue(decls, 'list-style-position');
      var listImage = getDeclValue(decls, 'list-style-image');
      if (listType) {
        listParts.push(listType);
      }
      if (listPosition) {
        listParts.push(listPosition);
      }
      if (listImage) {
        listParts.push(listImage);
      }
      return listParts.join(' ');
    }
    if (property === 'text-decoration') {
      var decoParts = [];
      var decoLine = getDeclValue(decls, 'text-decoration-line');
      var decoStyle = getDeclValue(decls, 'text-decoration-style');
      var decoColor = getDeclValue(decls, 'text-decoration-color');
      var decoThickness = getDeclValue(
        decls, 'text-decoration-thickness'
      );
      if (decoLine) {
        decoParts.push(decoLine);
      }
      if (decoStyle) {
        decoParts.push(decoStyle);
      }
      if (decoColor) {
        decoParts.push(decoColor);
      }
      if (decoThickness) {
        decoParts.push(decoThickness);
      }
      return decoParts.join(' ');
    }
    if (property === 'columns') {
      var colWidth = getDeclValue(decls, 'column-width');
      var colCount = getDeclValue(decls, 'column-count');
      return trimString(colWidth + ' ' + colCount);
    }
    return '';
  }

  function serializeDecls(decls) {
    var parts = [];
    for (var i = 0; i < decls.length; i++) {
      var decl = decls[i];
      var text = decl.property + ': ' + decl.value;
      if (decl.important) {
        text += ' !important';
      }
      parts.push(text + ';');
    }
    return parts.join(' ');
  }

  function syncStyleAttribute(element) {
    var cssText = serializeDecls(element._styleDecls);
    var index = findAttributeIndex(element, 'style');
    if (cssText === '') {
      if (index !== -1) {
        element.attributes.splice(index, 1);
      }
      return;
    }
    if (index === -1) {
      element.attributes.push({ name: 'style', value: cssText });
    } else {
      element.attributes[index].value = cssText;
    }
  }

  function createStyleDeclaration(element) {
    var style = {};
    var decls = function () {
      return element._styleDecls;
    };

    function changed() {
      syncStyleAttribute(element);
      mutated(element, {
        type: 'attributes',
        attributeName: 'style'
      });
    }

    Object.defineProperty(style, 'cssText', {
      enumerable: true,
      configurable: true,
      get: function () {
        return serializeDecls(decls());
      },
      set: function (value) {
        element._styleDecls = parseStyleText(toStringValue(value));
        changed();
      }
    });

    Object.defineProperty(style, 'length', {
      enumerable: true,
      configurable: true,
      get: function () {
        return decls().length;
      }
    });

    Object.defineProperty(style, 'parentRule', {
      enumerable: true,
      configurable: true,
      get: function () {
        return null;
      }
    });

    style.item = function (index) {
      var list = decls();
      var i = Number(index);
      if (!isFinite(i) || i < 0 || i >= list.length) {
        return '';
      }
      return list[Math.floor(i)].property;
    };

    style.getPropertyValue = function (property) {
      var name = trimString(property).toLowerCase();
      if (!name) {
        return '';
      }
      if (name.indexOf('--') === 0) {
        return getDeclValue(decls(), name);
      }
      if (isShorthandProperty(name)) {
        return composeShorthandValue(decls(), name);
      }
      return getDeclValue(decls(), name);
    };

    style.getPropertyPriority = function (property) {
      var name = trimString(property).toLowerCase();
      var targets = shorthandLonghands(name);
      for (var i = 0; i < targets.length; i++) {
        var index = findDeclIndex(decls(), targets[i]);
        if (index !== -1 && decls()[index].important) {
          return 'important';
        }
      }
      return '';
    };

    style.setProperty = function (property, value, priority) {
      var name = trimString(property).toLowerCase();
      if (!name) {
        return;
      }
      var text = value === null || value === undefined
        ? ''
        : trimString(value);
      if (text === '') {
        style.removeProperty(name);
        return;
      }
      var important = trimString(priority).toLowerCase() === 'important';
      var importantMatch = /!\s*important\s*$/i.exec(text);
      if (importantMatch) {
        important = true;
        text = trimString(text.slice(0, importantMatch.index));
      }
      setDeclInList(element._styleDecls, name, text, important);
      changed();
    };

    style.removeProperty = function (property) {
      var name = trimString(property).toLowerCase();
      if (!name) {
        return '';
      }
      var before = style.getPropertyValue(name);
      var countBefore = element._styleDecls.length;
      removeDeclFromList(element._styleDecls, name);
      if (element._styleDecls.length !== countBefore) {
        changed();
      }
      return before;
    };

    style.getPropertyCSSValue = function (property) {
      var value = style.getPropertyValue(property);
      if (value === '') {
        return null;
      }
      return {
        cssText: value,
        cssValueType: 1,
        toString: function () {
          return value;
        }
      };
    };

    style.toString = function () {
      return serializeDecls(decls());
    };

    style.toJSON = function () {
      return serializeDecls(decls());
    };

    if (typeof Symbol !== 'undefined' && Symbol.iterator) {
      style[Symbol.iterator] = function () {
        var list = decls().slice();
        var index = 0;
        return {
          next: function () {
            if (index >= list.length) {
              return { done: true, value: undefined };
            }
            var value = list[index].property;
            index++;
            return { done: false, value: value };
          }
        };
      };
    }

    for (var p = 0; p < STYLE_PROPERTIES.length; p++) {
      defineStyleAccessor(style, STYLE_PROPERTIES[p]);
    }
    defineStyleAccessor(style, 'cssFloat');

    if (typeof Proxy !== 'undefined') {
      return new Proxy(style, {
        get: function (target, prop) {
          if (typeof prop === 'string') {
            if (/^[0-9]+$/.test(prop)) {
              return target.item(Number(prop));
            }
            if (prop.indexOf('--') === 0) {
              return target.getPropertyValue(prop);
            }
            if (!(prop in target) && /^[a-zA-Z]/.test(prop) &&
                prop !== 'then' && prop !== 'toJSON') {
              var kebab = camelToKebab(prop);
              if (kebab !== prop || STYLE_PROPERTY_SET[prop]) {
                return target.getPropertyValue(kebab);
              }
            }
          }
          return target[prop];
        },
        set: function (target, prop, value) {
          if (typeof prop === 'string' && !(prop in target)) {
            if (prop.indexOf('--') === 0) {
              target.setProperty(prop, value);
              return true;
            }
            if (/^[a-zA-Z]/.test(prop)) {
              target.setProperty(camelToKebab(prop), value);
              return true;
            }
          }
          target[prop] = value;
          return true;
        },
        has: function (target, prop) {
          if (prop in target) {
            return true;
          }
          if (typeof prop === 'string' &&
              target.getPropertyValue(camelToKebab(prop)) !== '') {
            return true;
          }
          return false;
        },
        ownKeys: function (target) {
          var keys = Object.keys(target);
          var list = decls();
          for (var i = 0; i < list.length; i++) {
            var camel = kebabToCamel(list[i].property);
            if (keys.indexOf(camel) === -1) {
              keys.push(camel);
            }
            keys.push(String(i));
          }
          return keys;
        },
        getOwnPropertyDescriptor: function (target, prop) {
          var descriptor = Object.getOwnPropertyDescriptor(target, prop);
          if (descriptor) {
            return descriptor;
          }
          if (typeof prop === 'string') {
            var value;
            if (/^[0-9]+$/.test(prop)) {
              value = target.item(Number(prop));
            } else {
              value = target.getPropertyValue(camelToKebab(prop));
            }
            if (value !== '') {
              return {
                enumerable: true,
                configurable: true,
                writable: true,
                value: value
              };
            }
          }
          return undefined;
        }
      });
    }
    return style;
  }

  function defineStyleAccessor(style, camelName) {
    var kebab = camelToKebab(camelName);
    Object.defineProperty(style, camelName, {
      enumerable: true,
      configurable: true,
      get: function () {
        return style.getPropertyValue(kebab);
      },
      set: function (value) {
        if (value === null || value === undefined ||
            trimString(value) === '') {
          style.removeProperty(kebab);
          return;
        }
        style.setProperty(kebab, toStringValue(value));
      }
    });
  }

  /* ================================================================
   * 五、節點原型與樹操作
   * ================================================================ */

  function defineAccessor(target, name, getter, setter) {
    var descriptor = {
      enumerable: true,
      configurable: true,
      get: getter
    };
    if (setter) {
      descriptor.set = setter;
    }
    Object.defineProperty(target, name, descriptor);
  }

  function defineMethod(target, name, fn) {
    Object.defineProperty(target, name, {
      enumerable: false,
      writable: true,
      configurable: true,
      value: fn
    });
  }

  function mutated(node, record) {
    var doc = ownerDocumentOf(node);
    if (doc) {
      doc._dirty = true;
      doc._mutationCount = (doc._mutationCount || 0) + 1;
      if (typeof doc._onMutate === 'function') {
        try {
          doc._onMutate(doc, node, record || null);
        } catch (err) {
          doc._lastMutateError = err;
        }
      }
    }
    if (record) {
      var full = {
        type: record.type || 'childList',
        target: record.target || node,
        addedNodes: record.addedNodes || [],
        removedNodes: record.removedNodes || [],
        previousSibling: record.previousSibling || null,
        nextSibling: record.nextSibling || null,
        attributeName: record.attributeName || null,
        attributeNamespace: null,
        oldValue: record.oldValue !== undefined ? record.oldValue : null
      };
      notifyMutationObservers(full);
    }
  }

  function makeCollection(items) {
    var collection = items.slice();
    collection.item = function (index) {
      var i = Number(index);
      if (!isFinite(i) || i < 0 || i >= collection.length) {
        return null;
      }
      return collection[Math.floor(i)];
    };
    collection.namedItem = function (name) {
      var key = toStringValue(name);
      for (var i = 0; i < collection.length; i++) {
        var node = collection[i];
        if (isElementNode(node) &&
            (getAttributeValue(node, 'id') === key ||
             getAttributeValue(node, 'name') === key)) {
          return node;
        }
      }
      return null;
    };
    for (var j = 0; j < collection.length; j++) {
      var item = collection[j];
      if (isElementNode(item)) {
        var id = getAttributeValue(item, 'id');
        var nameAttr = getAttributeValue(item, 'name');
        if (id && !hasOwn(collection, id)) {
          collection[id] = item;
        }
        if (nameAttr && !hasOwn(collection, nameAttr)) {
          collection[nameAttr] = item;
        }
      }
    }
    return collection;
  }

  var NodeProto = {};
  var CharacterDataProto = Object.create(NodeProto);
  var TextProto = Object.create(CharacterDataProto);
  var CommentProto = Object.create(CharacterDataProto);
  var ElementProto = Object.create(NodeProto);
  var HTMLElementProto = Object.create(ElementProto);
  var DocumentFragmentProto = Object.create(NodeProto);
  var DocumentProto = Object.create(NodeProto);
  var tagPrototypes = {};
  var tagConstructors = {};

  function prototypeForTag(localName) {
    if (!hasOwn(tagPrototypes, localName)) {
      tagPrototypes[localName] = Object.create(HTMLElementProto);
    }
    return tagPrototypes[localName];
  }

  function makeNode(nodeType, nodeName, doc, proto) {
    var node = Object.create(proto || NodeProto);
    node.nodeType = nodeType;
    node.nodeName = nodeName;
    node.tagName = undefined;
    node.localName = null;
    node.namespaceURI = 'http://www.w3.org/1999/xhtml';
    node.prefix = null;
    node.attributes = [];
    node.childNodes = [];
    node.parentNode = null;
    node.ownerDocument = doc || null;
    node._listeners = {};
    node._onHandlers = {};
    node._box = null;
    node._computed = null;
    node._specified = null;
    node._styleDecls = [];
    node._value = undefined;
    node._checked = undefined;
    node._selected = undefined;
    node._scrollTop = 0;
    node._scrollLeft = 0;
    node._customValidity = '';
    node._selectionStart = null;
    node._selectionEnd = null;
    node._styleCache = null;
    node._classListCache = null;
    node._datasetCache = null;
    return node;
  }

  function createElementNode(tag, doc, options) {
    var localName = validateTagName(tag);
    var element = makeNode(
      NODE_TYPE.ELEMENT_NODE,
      localName.toUpperCase(),
      doc || null,
      prototypeForTag(localName)
    );
    element.tagName = localName.toUpperCase();
    element.localName = localName;
    if (options && options.is) {
      element.is = toStringValue(options.is);
      element.attributes.push({
        name: 'is',
        value: element.is
      });
    }
    return element;
  }

  function createTextNodeImpl(text, doc) {
    var node = makeNode(
      NODE_TYPE.TEXT_NODE,
      '#text',
      doc || null,
      TextProto
    );
    node.data = toStringValue(text);
    return node;
  }

  function createCommentImpl(text, doc) {
    var node = makeNode(
      NODE_TYPE.COMMENT_NODE,
      '#comment',
      doc || null,
      CommentProto
    );
    node.data = toStringValue(text);
    return node;
  }

  function createFragmentImpl(doc) {
    return makeNode(
      NODE_TYPE.DOCUMENT_FRAGMENT_NODE,
      '#document-fragment',
      doc || null,
      DocumentFragmentProto
    );
  }

  function adoptSubtree(node, doc) {
    if (!doc || node.nodeType === NODE_TYPE.DOCUMENT_NODE) {
      return;
    }
    walkNodes(node, function (current) {
      if (current.nodeType !== NODE_TYPE.DOCUMENT_NODE) {
        current.ownerDocument = doc;
      }
    });
  }

  function canHaveChildren(node) {
    return node.nodeType === NODE_TYPE.ELEMENT_NODE ||
      node.nodeType === NODE_TYPE.DOCUMENT_NODE ||
      node.nodeType === NODE_TYPE.DOCUMENT_FRAGMENT_NODE;
  }

  function assertCanInsert(parent, child, reference) {
    if (!isNode(child)) {
      throw new TypeError('要插入的物件不是節點');
    }
    if (!canHaveChildren(parent)) {
      throw hierarchyError('此節點不可擁有子節點');
    }
    if (child.nodeType === NODE_TYPE.DOCUMENT_NODE) {
      throw hierarchyError('不可將文件節點插入其他節點');
    }
    if (reference !== null && reference !== undefined &&
        reference.parentNode !== parent) {
      throw notFoundError('參考節點不是此節點的子節點');
    }
    var current = parent;
    while (current) {
      if (current === child) {
        throw hierarchyError('不可將節點插入自己或其後代之中');
      }
      current = current.parentNode;
    }
    if (parent.nodeType === NODE_TYPE.DOCUMENT_NODE &&
        child.nodeType === NODE_TYPE.TEXT_NODE) {
      throw hierarchyError('文件節點不可直接包含文字節點');
    }
  }

  function detachFromParent(child) {
    var parent = child.parentNode;
    if (!parent) {
      return null;
    }
    var index = parent.childNodes.indexOf(child);
    var previous = index > 0 ? parent.childNodes[index - 1] : null;
    var next = index !== -1 && index < parent.childNodes.length - 1
      ? parent.childNodes[index + 1]
      : null;
    if (index !== -1) {
      parent.childNodes.splice(index, 1);
    }
    child.parentNode = null;
    return {
      parent: parent,
      previousSibling: previous,
      nextSibling: next
    };
  }

  function insertNode(parent, child, reference) {
    assertCanInsert(parent, child, reference || null);
    if (child === reference) {
      return child;
    }
    var doc = ownerDocumentOf(parent);
    if (child.nodeType === NODE_TYPE.DOCUMENT_FRAGMENT_NODE) {
      var moving = child.childNodes.slice();
      if (moving.length === 0) {
        return child;
      }
      for (var i = 0; i < moving.length; i++) {
        assertCanInsert(parent, moving[i], reference || null);
      }
      var fragPrevious = null;
      var fragNext = reference || null;
      if (reference) {
        var refIndex = parent.childNodes.indexOf(reference);
        fragPrevious = refIndex > 0
          ? parent.childNodes[refIndex - 1]
          : null;
      } else if (parent.childNodes.length > 0) {
        fragPrevious = parent.childNodes[parent.childNodes.length - 1];
      }
      child.childNodes = [];
      var insertAt = reference
        ? parent.childNodes.indexOf(reference)
        : parent.childNodes.length;
      for (var m = 0; m < moving.length; m++) {
        moving[m].parentNode = parent;
        if (doc) {
          adoptSubtree(moving[m], doc);
        }
        parent.childNodes.splice(insertAt + m, 0, moving[m]);
      }
      mutated(parent, {
        type: 'childList',
        addedNodes: moving.slice(),
        previousSibling: fragPrevious,
        nextSibling: fragNext
      });
      return child;
    }
    var detached = detachFromParent(child);
    if (detached) {
      mutated(detached.parent, {
        type: 'childList',
        removedNodes: [child],
        previousSibling: detached.previousSibling,
        nextSibling: detached.nextSibling
      });
    }
    var previousSibling = null;
    var nextSibling = reference || null;
    if (reference) {
      var index = parent.childNodes.indexOf(reference);
      previousSibling = index > 0 ? parent.childNodes[index - 1] : null;
      parent.childNodes.splice(index, 0, child);
    } else {
      if (parent.childNodes.length > 0) {
        previousSibling = parent.childNodes[parent.childNodes.length - 1];
      }
      parent.childNodes.push(child);
    }
    child.parentNode = parent;
    if (doc) {
      adoptSubtree(child, doc);
    }
    mutated(parent, {
      type: 'childList',
      addedNodes: [child],
      previousSibling: previousSibling,
      nextSibling: nextSibling
    });
    return child;
  }

  function removeNodeFrom(parent, child) {
    if (!isNode(child) || child.parentNode !== parent) {
      throw notFoundError('要移除的節點不是此節點的子節點');
    }
    var detached = detachFromParent(child);
    mutated(parent, {
      type: 'childList',
      removedNodes: [child],
      previousSibling: detached.previousSibling,
      nextSibling: detached.nextSibling
    });
    return child;
  }

  function nodeToInsertable(value, doc) {
    if (isNode(value)) {
      return value;
    }
    return createTextNodeImpl(toStringValue(value), doc);
  }

  function cloneNodeImpl(node, deep) {
    var copy;
    if (node.nodeType === NODE_TYPE.ELEMENT_NODE) {
      copy = createElementNode(node.localName, node.ownerDocument);
      copy.attributes = node.attributes.map(function (attr) {
        return { name: attr.name, value: attr.value };
      });
      copy._styleDecls = node._styleDecls.map(function (decl) {
        return {
          property: decl.property,
          value: decl.value,
          important: !!decl.important
        };
      });
      copy._value = node._value;
      copy._checked = node._checked;
      copy._selected = node._selected;
      copy._scrollTop = node._scrollTop;
      copy._scrollLeft = node._scrollLeft;
      if (node.is) {
        copy.is = node.is;
      }
    } else if (node.nodeType === NODE_TYPE.TEXT_NODE) {
      copy = createTextNodeImpl(node.data, node.ownerDocument);
    } else if (node.nodeType === NODE_TYPE.COMMENT_NODE) {
      copy = createCommentImpl(node.data, node.ownerDocument);
    } else if (node.nodeType ===
               NODE_TYPE.DOCUMENT_FRAGMENT_NODE) {
      copy = createFragmentImpl(node.ownerDocument);
    } else if (node.nodeType === NODE_TYPE.DOCUMENT_NODE) {
      copy = createDocumentImpl();
      copy.childNodes = [];
      deep = true;
    } else {
      copy = makeNode(
        node.nodeType,
        node.nodeName,
        node.ownerDocument,
        Object.getPrototypeOf(node)
      );
      copy.tagName = node.tagName;
      copy.localName = node.localName;
      copy.data = node.data;
    }
    if (deep) {
      var children = node.childNodes.slice();
      for (var i = 0; i < children.length; i++) {
        var childCopy = cloneNodeImpl(children[i], true);
        childCopy.parentNode = copy;
        if (copy.nodeType === NODE_TYPE.DOCUMENT_NODE) {
          adoptSubtree(childCopy, copy);
        }
        copy.childNodes.push(childCopy);
      }
    }
    return copy;
  }

  function nodesEqual(a, b) {
    if (!isNode(a) || !isNode(b)) {
      return false;
    }
    if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) {
      return false;
    }
    if ((a.data || '') !== (b.data || '')) {
      return false;
    }
    if (a.attributes.length !== b.attributes.length) {
      return false;
    }
    for (var i = 0; i < a.attributes.length; i++) {
      var attr = a.attributes[i];
      if (getAttributeValue(b, attr.name) !== attr.value) {
        return false;
      }
    }
    if (a.childNodes.length !== b.childNodes.length) {
      return false;
    }
    for (var c = 0; c < a.childNodes.length; c++) {
      if (!nodesEqual(a.childNodes[c], b.childNodes[c])) {
        return false;
      }
    }
    return true;
  }

  function normalizeNode(node) {
    var children = node.childNodes.slice();
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      if (child.nodeType === NODE_TYPE.TEXT_NODE) {
        if (child.data === '') {
          if (child.parentNode === node) {
            removeNodeFrom(node, child);
          }
          continue;
        }
        var next = child.nextSibling;
        while (next && next.nodeType === NODE_TYPE.TEXT_NODE) {
          var following = next.nextSibling;
          child.data = toStringValue(child.data) + toStringValue(next.data);
          removeNodeFrom(node, next);
          next = following;
        }
      } else if (canHaveChildren(child)) {
        normalizeNode(child);
      }
    }
  }

  var nodeConstantNames = Object.keys(NODE_TYPE);
  for (var nc = 0; nc < nodeConstantNames.length; nc++) {
    NodeProto[nodeConstantNames[nc]] = NODE_TYPE[nodeConstantNames[nc]];
  }
  var positionConstantNames = Object.keys(DOCUMENT_POSITION);
  for (var pc = 0; pc < positionConstantNames.length; pc++) {
    NodeProto['DOCUMENT_POSITION_' + positionConstantNames[pc]] =
      DOCUMENT_POSITION[positionConstantNames[pc]];
  }

  defineAccessor(NodeProto, 'children', function () {
    var out = [];
    for (var i = 0; i < this.childNodes.length; i++) {
      if (this.childNodes[i].nodeType === NODE_TYPE.ELEMENT_NODE) {
        out.push(this.childNodes[i]);
      }
    }
    return makeCollection(out);
  });

  defineAccessor(NodeProto, 'childElementCount', function () {
    var count = 0;
    for (var i = 0; i < this.childNodes.length; i++) {
      if (this.childNodes[i].nodeType === NODE_TYPE.ELEMENT_NODE) {
        count++;
      }
    }
    return count;
  });

  defineAccessor(NodeProto, 'firstChild', function () {
    return this.childNodes.length > 0 ? this.childNodes[0] : null;
  });

  defineAccessor(NodeProto, 'lastChild', function () {
    return this.childNodes.length > 0
      ? this.childNodes[this.childNodes.length - 1]
      : null;
  });

  defineAccessor(NodeProto, 'firstElementChild', function () {
    for (var i = 0; i < this.childNodes.length; i++) {
      if (this.childNodes[i].nodeType === NODE_TYPE.ELEMENT_NODE) {
        return this.childNodes[i];
      }
    }
    return null;
  });

  defineAccessor(NodeProto, 'lastElementChild', function () {
    for (var i = this.childNodes.length - 1; i >= 0; i--) {
      if (this.childNodes[i].nodeType === NODE_TYPE.ELEMENT_NODE) {
        return this.childNodes[i];
      }
    }
    return null;
  });

  defineAccessor(NodeProto, 'nextSibling', function () {
    if (!this.parentNode) {
      return null;
    }
    var siblings = this.parentNode.childNodes;
    var index = siblings.indexOf(this);
    return index !== -1 && index < siblings.length - 1
      ? siblings[index + 1]
      : null;
  });

  defineAccessor(NodeProto, 'previousSibling', function () {
    if (!this.parentNode) {
      return null;
    }
    var siblings = this.parentNode.childNodes;
    var index = siblings.indexOf(this);
    return index > 0 ? siblings[index - 1] : null;
  });

  defineAccessor(NodeProto, 'nextElementSibling', function () {
    var current = this.nextSibling;
    while (current) {
      if (current.nodeType === NODE_TYPE.ELEMENT_NODE) {
        return current;
      }
      current = current.nextSibling;
    }
    return null;
  });

  defineAccessor(NodeProto, 'previousElementSibling', function () {
    var current = this.previousSibling;
    while (current) {
      if (current.nodeType === NODE_TYPE.ELEMENT_NODE) {
        return current;
      }
      current = current.previousSibling;
    }
    return null;
  });

  defineAccessor(NodeProto, 'parentElement', function () {
    return this.parentNode &&
      this.parentNode.nodeType === NODE_TYPE.ELEMENT_NODE
      ? this.parentNode
      : null;
  });

  defineAccessor(NodeProto, 'isConnected', function () {
    var root = rootOf(this);
    return !!root && root.nodeType === NODE_TYPE.DOCUMENT_NODE;
  });

  defineAccessor(NodeProto, 'baseURI', function () {
    var doc = ownerDocumentOf(this);
    if (doc && doc.location && doc.location.href) {
      return doc.location.href;
    }
    return 'about:blank';
  });

  defineAccessor(NodeProto, 'textContent',
    function () {
      if (this.nodeType === NODE_TYPE.DOCUMENT_NODE) {
        return null;
      }
      if (this.nodeType === NODE_TYPE.TEXT_NODE ||
          this.nodeType === NODE_TYPE.COMMENT_NODE) {
        return toStringValue(this.data);
      }
      var out = '';
      walkNodes(this, function (current) {
        if (current !== this &&
            current.nodeType === NODE_TYPE.TEXT_NODE) {
          out += toStringValue(current.data);
        }
      }, this);
      return out;
    },
    function (value) {
      var text = value === null || value === undefined
        ? ''
        : toStringValue(value);
      if (this.nodeType === NODE_TYPE.DOCUMENT_NODE) {
        return;
      }
      if (this.nodeType === NODE_TYPE.TEXT_NODE ||
          this.nodeType === NODE_TYPE.COMMENT_NODE) {
        var oldValue = toStringValue(this.data);
        this.data = text;
        mutated(this, {
          type: 'characterData',
          oldValue: oldValue
        });
        return;
      }
      var removed = this.childNodes.slice();
      for (var i = 0; i < removed.length; i++) {
        removed[i].parentNode = null;
      }
      this.childNodes = [];
      var added = [];
      if (text !== '') {
        var textNode = createTextNodeImpl(
          text,
          ownerDocumentOf(this)
        );
        textNode.parentNode = this;
        this.childNodes.push(textNode);
        added.push(textNode);
      }
      mutated(this, {
        type: 'childList',
        addedNodes: added,
        removedNodes: removed
      });
    }
  );

  defineAccessor(NodeProto, 'nodeValue',
    function () {
      if (this.nodeType === NODE_TYPE.TEXT_NODE ||
          this.nodeType === NODE_TYPE.COMMENT_NODE) {
        return toStringValue(this.data);
      }
      return null;
    },
    function (value) {
      if (this.nodeType === NODE_TYPE.TEXT_NODE ||
          this.nodeType === NODE_TYPE.COMMENT_NODE) {
        this.textContent = value;
      }
    }
  );

  defineMethod(NodeProto, 'appendChild', function (child) {
    return insertNode(this, child, null);
  });

  defineMethod(NodeProto, 'insertBefore', function (child, reference) {
    return insertNode(this, child, reference || null);
  });

  defineMethod(NodeProto, 'removeChild', function (child) {
    return removeNodeFrom(this, child);
  });

  defineMethod(NodeProto, 'replaceChild', function (newChild, oldChild) {
    if (!isNode(oldChild) || oldChild.parentNode !== this) {
      throw notFoundError('要取代的節點不是此節點的子節點');
    }
    if (newChild === oldChild) {
      return oldChild;
    }
    insertNode(this, newChild, oldChild);
    removeNodeFrom(this, oldChild);
    return oldChild;
  });

  defineMethod(NodeProto, 'remove', function (index) {
    if (this.nodeType === NODE_TYPE.ELEMENT_NODE &&
        this.localName === 'select' && arguments.length > 0) {
      removeSelectOption(this, index);
      return;
    }
    if (this.parentNode) {
      removeNodeFrom(this.parentNode, this);
    }
  });

  defineMethod(NodeProto, 'cloneNode', function (deep) {
    return cloneNodeImpl(this, !!deep);
  });

  defineMethod(NodeProto, 'contains', function (other) {
    if (!isNode(other)) {
      return false;
    }
    var current = other;
    while (current) {
      if (current === this) {
        return true;
      }
      current = current.parentNode;
    }
    return false;
  });

  defineMethod(NodeProto, 'getRootNode', function () {
    return rootOf(this);
  });

  defineMethod(NodeProto, 'hasChildNodes', function () {
    return this.childNodes.length > 0;
  });

  defineMethod(NodeProto, 'isSameNode', function (other) {
    return this === other;
  });

  defineMethod(NodeProto, 'isEqualNode', function (other) {
    return nodesEqual(this, other);
  });

  defineMethod(NodeProto, 'normalize', function () {
    normalizeNode(this);
  });

  defineMethod(NodeProto, 'compareDocumentPosition', function (other) {
    if (!isNode(other)) {
      throw new TypeError('compareDocumentPosition 需要節點參數');
    }
    if (this === other) {
      return 0;
    }
    var thisRoot = rootOf(this);
    var otherRoot = rootOf(other);
    if (thisRoot !== otherRoot) {
      return DOCUMENT_POSITION.DISCONNECTED |
        DOCUMENT_POSITION.IMPLEMENTATION_SPECIFIC |
        DOCUMENT_POSITION.PRECEDING;
    }
    if (this.contains(other)) {
      return DOCUMENT_POSITION.CONTAINED_BY |
        DOCUMENT_POSITION.FOLLOWING;
    }
    if (other.contains(this)) {
      return DOCUMENT_POSITION.CONTAINS |
        DOCUMENT_POSITION.PRECEDING;
    }
    var order = [];
    walkNodes(thisRoot, function (current) {
      order.push(current);
    });
    var thisIndex = order.indexOf(this);
    var otherIndex = order.indexOf(other);
    if (otherIndex < thisIndex) {
      return DOCUMENT_POSITION.PRECEDING;
    }
    return DOCUMENT_POSITION.FOLLOWING;
  });

  defineMethod(NodeProto, 'prepend', function () {
    if (!canHaveChildren(this)) {
      throw hierarchyError('此節點不可擁有子節點');
    }
    var doc = ownerDocumentOf(this);
    var reference = this.firstChild;
    for (var i = 0; i < arguments.length; i++) {
      insertNode(this, nodeToInsertable(arguments[i], doc), reference);
    }
  });

  defineMethod(NodeProto, 'append', function () {
    if (!canHaveChildren(this)) {
      throw hierarchyError('此節點不可擁有子節點');
    }
    var doc = ownerDocumentOf(this);
    for (var i = 0; i < arguments.length; i++) {
      insertNode(this, nodeToInsertable(arguments[i], doc), null);
    }
  });

  defineMethod(NodeProto, 'replaceChildren', function () {
    if (!canHaveChildren(this)) {
      throw hierarchyError('此節點不可擁有子節點');
    }
    var removed = this.childNodes.slice();
    for (var i = 0; i < removed.length; i++) {
      removed[i].parentNode = null;
    }
    this.childNodes = [];
    var doc = ownerDocumentOf(this);
    var added = [];
    for (var a = 0; a < arguments.length; a++) {
      var node = nodeToInsertable(arguments[a], doc);
      if (node.nodeType === NODE_TYPE.DOCUMENT_FRAGMENT_NODE) {
        added = added.concat(node.childNodes.slice());
      } else {
        added.push(node);
      }
      insertNode(this, node, null);
    }
    if (removed.length > 0 && arguments.length === 0) {
      mutated(this, {
        type: 'childList',
        removedNodes: removed
      });
    }
  });

  defineMethod(NodeProto, 'before', function () {
    if (!this.parentNode) {
      return;
    }
    var parent = this.parentNode;
    var doc = ownerDocumentOf(this);
    for (var i = 0; i < arguments.length; i++) {
      var node = nodeToInsertable(arguments[i], doc);
      if (node !== this) {
        insertNode(parent, node, this);
      }
    }
  });

  defineMethod(NodeProto, 'after', function () {
    if (!this.parentNode) {
      return;
    }
    var parent = this.parentNode;
    var doc = ownerDocumentOf(this);
    var reference = this.nextSibling;
    for (var i = 0; i < arguments.length; i++) {
      var node = nodeToInsertable(arguments[i], doc);
      if (node !== this) {
        insertNode(parent, node, reference);
      }
    }
  });

  defineMethod(NodeProto, 'replaceWith', function () {
    if (!this.parentNode) {
      return;
    }
    var parent = this.parentNode;
    var doc = ownerDocumentOf(this);
    var reference = this.nextSibling;
    var nodes = [];
    for (var i = 0; i < arguments.length; i++) {
      nodes.push(nodeToInsertable(arguments[i], doc));
    }
    removeNodeFrom(parent, this);
    for (var n = 0; n < nodes.length; n++) {
      if (nodes[n] !== this) {
        insertNode(parent, nodes[n], reference);
      }
    }
  });

  defineMethod(NodeProto, 'getElementsByTagName', function (tag) {
    return getElementsByTagNameImpl(this, tag);
  });

  defineMethod(NodeProto, 'getElementsByClassName', function (names) {
    return getElementsByClassNameImpl(this, names);
  });

  defineMethod(NodeProto, 'querySelector', function (selector) {
    var results = querySelectorAllImpl(this, selector);
    return results.length > 0 ? results[0] : null;
  });

  defineMethod(NodeProto, 'querySelectorAll', function (selector) {
    return querySelectorAllImpl(this, selector);
  });

  /* CharacterData（text / comment 共用） */

  defineAccessor(CharacterDataProto, 'length', function () {
    return toStringValue(this.data).length;
  });

  defineMethod(CharacterDataProto, 'substringData', function (offset, count) {
    var text = toStringValue(this.data);
    var start = clampNumber(offset, 0, text.length);
    var length = Math.max(0, Number(count) || 0);
    return text.slice(start, start + length);
  });

  defineMethod(CharacterDataProto, 'appendData', function (data) {
    this.data = toStringValue(this.data) + toStringValue(data);
    mutated(this, { type: 'characterData' });
  });

  defineMethod(CharacterDataProto, 'insertData', function (offset, data) {
    var text = toStringValue(this.data);
    var start = clampNumber(offset, 0, text.length);
    this.data = text.slice(0, start) + toStringValue(data) +
      text.slice(start);
    mutated(this, { type: 'characterData' });
  });

  defineMethod(CharacterDataProto, 'deleteData', function (offset, count) {
    var text = toStringValue(this.data);
    var start = clampNumber(offset, 0, text.length);
    var length = Math.max(0, Number(count) || 0);
    this.data = text.slice(0, start) + text.slice(start + length);
    mutated(this, { type: 'characterData' });
  });

  defineMethod(CharacterDataProto, 'replaceData', function (
    offset, count, data
  ) {
    var text = toStringValue(this.data);
    var start = clampNumber(offset, 0, text.length);
    var length = Math.max(0, Number(count) || 0);
    this.data = text.slice(0, start) + toStringValue(data) +
      text.slice(start + length);
    mutated(this, { type: 'characterData' });
  });

  defineAccessor(TextProto, 'wholeText', function () {
    var parts = [toStringValue(this.data)];
    var previous = this.previousSibling;
    while (previous &&
           previous.nodeType === NODE_TYPE.TEXT_NODE) {
      parts.unshift(toStringValue(previous.data));
      previous = previous.previousSibling;
    }
    var next = this.nextSibling;
    while (next && next.nodeType === NODE_TYPE.TEXT_NODE) {
      parts.push(toStringValue(next.data));
      next = next.nextSibling;
    }
    return parts.join('');
  });

  defineMethod(TextProto, 'splitText', function (offset) {
    var text = toStringValue(this.data);
    var start = clampNumber(offset, 0, text.length);
    var tail = createTextNodeImpl(
      text.slice(start),
      ownerDocumentOf(this)
    );
    this.data = text.slice(0, start);
    if (this.parentNode) {
      insertNode(this.parentNode, tail, this.nextSibling);
    }
    mutated(this, { type: 'characterData' });
    return tail;
  });

  /* ================================================================
   * 六、屬性、classList、dataset、反射屬性
   * ================================================================ */

  function findAttributeIndex(element, name) {
    var key = toStringValue(name).toLowerCase();
    var attrs = element.attributes || [];
    for (var i = 0; i < attrs.length; i++) {
      if (attrs[i].name === key) {
        return i;
      }
    }
    return -1;
  }

  function getAttributeValue(element, name) {
    if (!isElementNode(element)) {
      return null;
    }
    var index = findAttributeIndex(element, name);
    return index === -1 ? null : element.attributes[index].value;
  }

  function setAttributeImpl(element, name, value, silent) {
    var key = validateAttributeName(name);
    var text = toStringValue(value);
    var index = findAttributeIndex(element, key);
    var oldValue = index === -1 ? null : element.attributes[index].value;
    if (index === -1) {
      element.attributes.push({ name: key, value: text });
    } else {
      element.attributes[index].value = text;
    }
    if (key === 'style') {
      element._styleDecls = parseStyleText(text);
      syncStyleAttribute(element);
    }
    if (key === 'checked' && element._checked === undefined) {
      element._checked = true;
    }
    if (key === 'selected' && element._selected === undefined) {
      element._selected = true;
    }
    if (!silent) {
      mutated(element, {
        type: 'attributes',
        attributeName: key,
        oldValue: oldValue
      });
    }
    return oldValue;
  }

  function removeAttributeImpl(element, name, silent) {
    var key = toStringValue(name).toLowerCase();
    var index = findAttributeIndex(element, key);
    if (index === -1) {
      return null;
    }
    var oldValue = element.attributes[index].value;
    element.attributes.splice(index, 1);
    if (key === 'style') {
      element._styleDecls = [];
    }
    if (!silent) {
      mutated(element, {
        type: 'attributes',
        attributeName: key,
        oldValue: oldValue
      });
    }
    return oldValue;
  }

  defineMethod(ElementProto, 'getAttribute', function (name) {
    return getAttributeValue(this, name);
  });

  defineMethod(ElementProto, 'setAttribute', function (name, value) {
    setAttributeImpl(this, name, value, false);
  });

  defineMethod(ElementProto, 'removeAttribute', function (name) {
    removeAttributeImpl(this, name, false);
  });

  defineMethod(ElementProto, 'hasAttribute', function (name) {
    return findAttributeIndex(this, name) !== -1;
  });

  defineMethod(ElementProto, 'hasAttributes', function () {
    return this.attributes.length > 0;
  });

  defineMethod(ElementProto, 'getAttributeNames', function () {
    return this.attributes.map(function (attr) {
      return attr.name;
    });
  });

  defineMethod(ElementProto, 'toggleAttribute', function (name, force) {
    var key = validateAttributeName(name);
    var present = findAttributeIndex(this, key) !== -1;
    var shouldAdd = force !== undefined ? !!force : !present;
    if (shouldAdd && !present) {
      setAttributeImpl(this, key, '', false);
    } else if (!shouldAdd && present) {
      removeAttributeImpl(this, key, false);
    }
    return shouldAdd;
  });

  defineMethod(ElementProto, 'getAttributeNode', function (name) {
    var index = findAttributeIndex(this, name);
    if (index === -1) {
      return null;
    }
    var attr = this.attributes[index];
    return makeAttributeNode(attr.name, attr.value, this);
  });

  defineMethod(ElementProto, 'setAttributeNode', function (attrNode) {
    if (!attrNode || typeof attrNode.name !== 'string') {
      throw new TypeError('setAttributeNode 需要屬性節點');
    }
    var previous = this.getAttributeNode(attrNode.name);
    setAttributeImpl(this, attrNode.name, attrNode.value, false);
    attrNode.ownerElement = this;
    return previous;
  });

  defineMethod(ElementProto, 'removeAttributeNode', function (attrNode) {
    if (!attrNode || findAttributeIndex(this, attrNode.name) === -1) {
      throw notFoundError('找不到要移除的屬性');
    }
    removeAttributeImpl(this, attrNode.name, false);
    return attrNode;
  });

  function makeAttributeNode(name, value, ownerElement) {
    var node = makeNode(
      NODE_TYPE.ATTRIBUTE_NODE,
      name,
      ownerElement ? ownerDocumentOf(ownerElement) : null,
      NodeProto
    );
    node.name = name;
    node.localName = name;
    node.value = toStringValue(value);
    node.specified = true;
    node.ownerElement = ownerElement || null;
    return node;
  }

  defineAccessor(ElementProto, 'style', function () {
    if (!this._styleCache) {
      this._styleCache = createStyleDeclaration(this);
    }
    return this._styleCache;
  }, function (value) {
    this.style.cssText = toStringValue(value);
  });

  function classTokens(element) {
    return uniqueTokens(splitTokens(getAttributeValue(element, 'class')));
  }

  function writeClassTokens(element, tokens) {
    var unique = uniqueTokens(tokens);
    if (unique.length === 0) {
      removeAttributeImpl(element, 'class', false);
    } else {
      setAttributeImpl(element, 'class', unique.join(' '), false);
    }
  }

  function createClassList(element) {
    var list = {};
    Object.defineProperty(list, 'length', {
      enumerable: true,
      configurable: true,
      get: function () {
        return classTokens(element).length;
      }
    });
    Object.defineProperty(list, 'value', {
      enumerable: true,
      configurable: true,
      get: function () {
        return getAttributeValue(element, 'class') || '';
      },
      set: function (value) {
        setAttributeImpl(element, 'class', toStringValue(value), false);
      }
    });
    list.item = function (index) {
      var tokens = classTokens(element);
      var i = Number(index);
      return isFinite(i) && i >= 0 && i < tokens.length
        ? tokens[Math.floor(i)]
        : null;
    };
    list.contains = function (token) {
      return classTokens(element).indexOf(toStringValue(token)) !== -1;
    };
    list.add = function () {
      var tokens = classTokens(element);
      for (var i = 0; i < arguments.length; i++) {
        var token = validateToken(arguments[i], 'class 名稱');
        if (tokens.indexOf(token) === -1) {
          tokens.push(token);
        }
      }
      writeClassTokens(element, tokens);
    };
    list.remove = function () {
      var removing = {};
      for (var i = 0; i < arguments.length; i++) {
        removing[validateToken(arguments[i], 'class 名稱')] = true;
      }
      writeClassTokens(element, classTokens(element).filter(
        function (token) {
          return !removing[token];
        }
      ));
    };
    list.toggle = function (token, force) {
      var name = validateToken(token, 'class 名稱');
      var present = list.contains(name);
      var shouldAdd = force !== undefined ? !!force : !present;
      if (shouldAdd && !present) {
        list.add(name);
      } else if (!shouldAdd && present) {
        list.remove(name);
      }
      return shouldAdd;
    };
    list.replace = function (oldToken, newToken) {
      var oldName = validateToken(oldToken, 'class 名稱');
      var newName = validateToken(newToken, 'class 名稱');
      var tokens = classTokens(element);
      var index = tokens.indexOf(oldName);
      if (index === -1) {
        return false;
      }
      tokens[index] = newName;
      writeClassTokens(element, tokens);
      return true;
    };
    list.supports = function () {
      return true;
    };
    list.forEach = function (fn, thisArg) {
      classTokens(element).forEach(fn, thisArg);
    };
    list.entries = function () {
      return classTokens(element).map(function (token, index) {
        return [index, token];
      })[Symbol.iterator]();
    };
    list.keys = function () {
      return classTokens(element).map(function (token, index) {
        return index;
      })[Symbol.iterator]();
    };
    list.values = function () {
      return classTokens(element)[Symbol.iterator]();
    };
    list.toString = function () {
      return getAttributeValue(element, 'class') || '';
    };
    list.toJSON = function () {
      return list.toString();
    };
    if (typeof Symbol !== 'undefined' && Symbol.iterator) {
      list[Symbol.iterator] = function () {
        return classTokens(element)[Symbol.iterator]();
      };
    }
    return list;
  }

  defineAccessor(ElementProto, 'classList', function () {
    if (!this._classListCache) {
      this._classListCache = createClassList(this);
    }
    return this._classListCache;
  });

  function createDataset(element) {
    var target = {};
    function readAll() {
      var out = {};
      for (var i = 0; i < element.attributes.length; i++) {
        var attr = element.attributes[i];
        if (attr.name.indexOf('data-') === 0 && attr.name.length > 5) {
          out[dataAttrToDatasetKey(attr.name)] = attr.value;
        }
      }
      return out;
    }
    if (typeof Proxy === 'undefined') {
      var synced = readAll();
      return synced;
    }
    return new Proxy(target, {
      get: function (obj, prop) {
        if (typeof prop !== 'string') {
          return obj[prop];
        }
        var value = getAttributeValue(
          element,
          datasetKeyToDataAttr(prop)
        );
        return value === null ? undefined : value;
      },
      set: function (obj, prop, value) {
        setAttributeImpl(
          element,
          datasetKeyToDataAttr(prop),
          toStringValue(value),
          false
        );
        return true;
      },
      deleteProperty: function (obj, prop) {
        removeAttributeImpl(
          element,
          datasetKeyToDataAttr(prop),
          false
        );
        return true;
      },
      has: function (obj, prop) {
        return typeof prop === 'string' &&
          getAttributeValue(element, datasetKeyToDataAttr(prop)) !== null;
      },
      ownKeys: function () {
        return Object.keys(readAll());
      },
      getOwnPropertyDescriptor: function (obj, prop) {
        var all = readAll();
        if (hasOwn(all, prop)) {
          return {
            enumerable: true,
            configurable: true,
            writable: true,
            value: all[prop]
          };
        }
        return undefined;
      }
    });
  }

  defineAccessor(ElementProto, 'dataset', function () {
    if (!this._datasetCache) {
      this._datasetCache = createDataset(this);
    }
    return this._datasetCache;
  });

  function defineReflectedAttribute(prop, attr, type) {
    defineAccessor(HTMLElementProto, prop,
      function () {
        var value = getAttributeValue(this, attr);
        if (type === 'boolean') {
          return value !== null;
        }
        if (type === 'boolean-string') {
          if (value === null) {
            return prop === 'contentEditable' ? 'inherit' : false;
          }
          if (value === '' || value.toLowerCase() === 'true') {
            return prop === 'contentEditable' ? 'true' : true;
          }
          if (value.toLowerCase() === 'false') {
            return prop === 'contentEditable' ? 'false' : false;
          }
          return value;
        }
        if (type === 'number') {
          if (value === null) {
            return prop === 'maxLength' || prop === 'minLength' ? -1 : 0;
          }
          var parsed = parseInt(value, 10);
          return isFinite(parsed) ? parsed : 0;
        }
        return value === null ? '' : value;
      },
      function (newValue) {
        if (type === 'boolean') {
          if (newValue) {
            setAttributeImpl(this, attr, '', false);
          } else {
            removeAttributeImpl(this, attr, false);
          }
          return;
        }
        if (type === 'boolean-string') {
          if (newValue === true || newValue === 'true' ||
              newValue === '') {
            setAttributeImpl(this, attr, 'true', false);
          } else if (newValue === false || newValue === 'false') {
            setAttributeImpl(this, attr, 'false', false);
          } else if (newValue === 'inherit' &&
                     prop === 'contentEditable') {
            removeAttributeImpl(this, attr, false);
          } else {
            setAttributeImpl(this, attr, toStringValue(newValue), false);
          }
          return;
        }
        setAttributeImpl(this, attr, toStringValue(newValue), false);
      }
    );
  }

  for (var ra = 0; ra < REFLECTED_ATTRIBUTES.length; ra++) {
    defineReflectedAttribute(
      REFLECTED_ATTRIBUTES[ra][0],
      REFLECTED_ATTRIBUTES[ra][1],
      REFLECTED_ATTRIBUTES[ra][2]
    );
  }
  for (var ap = 0; ap < ARIA_PROPERTIES.length; ap++) {
    defineReflectedAttribute(
      ARIA_PROPERTIES[ap],
      ariaPropertyToAttr(ARIA_PROPERTIES[ap]),
      'string'
    );
  }

  defineAccessor(HTMLElementProto, 'isContentEditable', function () {
    var current = this;
    while (current && isElementNode(current)) {
      var value = getAttributeValue(current, 'contenteditable');
      if (value !== null) {
        return value === '' || value.toLowerCase() === 'true' ||
          value.toLowerCase() === 'plaintext-only';
      }
      current = current.parentElement;
    }
    return false;
  });

  defineAccessor(HTMLElementProto, 'tabIndex',
    function () {
      var value = getAttributeValue(this, 'tabindex');
      if (value !== null) {
        var parsed = parseInt(value, 10);
        return isFinite(parsed) ? parsed : -1;
      }
      if (FOCUSABLE_SET[this.localName] && !this.disabled) {
        if (this.localName === 'a' &&
            getAttributeValue(this, 'href') === null) {
          return -1;
        }
        if (this.localName === 'input' &&
            (getAttributeValue(this, 'type') || '').toLowerCase() ===
              'hidden') {
          return -1;
        }
        return 0;
      }
      if (this.isContentEditable) {
        return 0;
      }
      return -1;
    },
    function (value) {
      setAttributeImpl(this, 'tabindex', toStringValue(value), false);
    }
  );

  defineAccessor(HTMLElementProto, 'autocorrect',
    function () {
      var value = getAttributeValue(this, 'autocorrect');
      return value === null ? true : value.toLowerCase() !== 'off';
    },
    function (value) {
      setAttributeImpl(
        this, 'autocorrect', value ? 'on' : 'off', false
      );
    }
  );

  /* ================================================================
   * 七、innerHTML / outerHTML / innerText（委派 B.html 或 fallback）
   * ================================================================ */

  function serializeNodeFallback(node) {
    if (!isNode(node)) {
      return '';
    }
    if (node.nodeType === NODE_TYPE.TEXT_NODE) {
      var parent = node.parentNode;
      if (parent && isElementNode(parent) &&
          RAW_TEXT_SET[parent.localName]) {
        return toStringValue(node.data);
      }
      return escapeHtmlText(node.data);
    }
    if (node.nodeType === NODE_TYPE.COMMENT_NODE) {
      return '<!--' + toStringValue(node.data) + '-->';
    }
    if (node.nodeType === NODE_TYPE.DOCUMENT_NODE ||
        node.nodeType === NODE_TYPE.DOCUMENT_FRAGMENT_NODE) {
      return node.childNodes.map(serializeNodeFallback).join('');
    }
    if (node.nodeType !== NODE_TYPE.ELEMENT_NODE) {
      return '';
    }
    var tag = node.localName;
    var out = '<' + tag;
    for (var i = 0; i < node.attributes.length; i++) {
      var attr = node.attributes[i];
      if (BOOLEAN_ATTR_SET[attr.name] &&
          (attr.value === '' || attr.value === attr.name)) {
        out += ' ' + attr.name;
      } else {
        out += ' ' + attr.name + '="' +
          escapeHtmlAttribute(attr.value) + '"';
      }
    }
    out += '>';
    if (VOID_SET[tag]) {
      return out;
    }
    out += node.childNodes.map(serializeNodeFallback).join('');
    out += '</' + tag + '>';
    return out;
  }

  function serializeInnerFallback(element) {
    return element.childNodes.map(serializeNodeFallback).join('');
  }

  var IMPLIED_END_TAGS = {
    p: [
      'address', 'article', 'aside', 'blockquote', 'div', 'dl',
      'fieldset', 'figure', 'footer', 'form', 'h1', 'h2', 'h3',
      'h4', 'h5', 'h6', 'header', 'hr', 'main', 'nav', 'ol',
      'p', 'pre', 'section', 'table', 'ul'
    ],
    li: ['li'],
    dt: ['dt', 'dd'],
    dd: ['dt', 'dd'],
    tr: ['tr'],
    td: ['td', 'th', 'tr'],
    th: ['td', 'th', 'tr'],
    thead: ['tbody', 'tfoot'],
    tbody: ['tbody', 'tfoot'],
    option: ['option', 'optgroup'],
    optgroup: ['optgroup'],
    head: ['body'],
    a: ['a'],
    button: ['button']
  };

  function parseFragmentFallback(html, doc, contextTag) {
    var fragment = createFragmentImpl(doc);
    var source = toStringValue(html);
    var stack = [fragment];
    var position = 0;
    var length = source.length;

    function currentParent() {
      return stack[stack.length - 1];
    }

    function appendText(text, decode) {
      if (!text) {
        return;
      }
      var value = decode === false ? text : decodeEntities(text);
      if (value === '') {
        return;
      }
      var parent = currentParent();
      var last = parent.childNodes[parent.childNodes.length - 1];
      if (last && last.nodeType === NODE_TYPE.TEXT_NODE) {
        last.data = toStringValue(last.data) + value;
      } else {
        var node = createTextNodeImpl(value, doc);
        node.parentNode = parent;
        parent.childNodes.push(node);
      }
    }

    function closeImpliedFor(tag) {
      var changed = true;
      while (changed && stack.length > 1) {
        changed = false;
        var top = stack[stack.length - 1];
        if (!isElementNode(top)) {
          break;
        }
        var closers = IMPLIED_END_TAGS[top.localName];
        if (closers && closers.indexOf(tag) !== -1) {
          stack.pop();
          changed = true;
        }
      }
    }

    function handleEndTag(tag) {
      for (var i = stack.length - 1; i >= 1; i--) {
        if (isElementNode(stack[i]) && stack[i].localName === tag) {
          stack.length = i;
          return;
        }
      }
    }

    while (position < length) {
      var lt = source.indexOf('<', position);
      if (lt === -1) {
        appendText(source.slice(position), true);
        break;
      }
      if (lt > position) {
        appendText(source.slice(position, lt), true);
        position = lt;
      }
      if (source.slice(position, position + 4) === '<!--') {
        var commentEnd = source.indexOf('-->', position + 4);
        var commentText = commentEnd === -1
          ? source.slice(position + 4)
          : source.slice(position + 4, commentEnd);
        var comment = createCommentImpl(commentText, doc);
        comment.parentNode = currentParent();
        currentParent().childNodes.push(comment);
        position = commentEnd === -1 ? length : commentEnd + 3;
        continue;
      }
      if (source.slice(position, position + 2) === '<!' ||
          source.slice(position, position + 2) === '<?') {
        var declEnd = source.indexOf('>', position + 2);
        position = declEnd === -1 ? length : declEnd + 1;
        continue;
      }
      var tagMatch = /^<(\/?)\s*([a-zA-Z][a-zA-Z0-9._-]*)/.exec(
        source.slice(position)
      );
      if (!tagMatch) {
        appendText('<', false);
        position++;
        continue;
      }
      var isEnd = tagMatch[1] === '/';
      var tag = tagMatch[2].toLowerCase();
      var cursor = position + tagMatch[0].length;
      if (isEnd) {
        var endClose = source.indexOf('>', cursor);
        position = endClose === -1 ? length : endClose + 1;
        if (!VOID_SET[tag]) {
          handleEndTag(tag);
        }
        continue;
      }
      var attributes = [];
      var selfClosing = false;
      while (cursor < length) {
        while (cursor < length && /\s/.test(source.charAt(cursor))) {
          cursor++;
        }
        if (source.slice(cursor, cursor + 2) === '/>') {
          selfClosing = true;
          cursor += 2;
          break;
        }
        if (source.charAt(cursor) === '>') {
          cursor++;
          break;
        }
        var attrMatch = /^[^\s"'<>\/=]+/.exec(source.slice(cursor));
        if (!attrMatch) {
          cursor++;
          continue;
        }
        var attrName = attrMatch[0].toLowerCase();
        cursor += attrMatch[0].length;
        while (cursor < length && /\s/.test(source.charAt(cursor))) {
          cursor++;
        }
        var attrValue = '';
        if (source.charAt(cursor) === '=') {
          cursor++;
          while (cursor < length && /\s/.test(source.charAt(cursor))) {
            cursor++;
          }
          var quote = source.charAt(cursor);
          if (quote === '"' || quote === "'") {
            var quoteEnd = source.indexOf(quote, cursor + 1);
            if (quoteEnd === -1) {
              attrValue = source.slice(cursor + 1);
              cursor = length;
            } else {
              attrValue = source.slice(cursor + 1, quoteEnd);
              cursor = quoteEnd + 1;
            }
          } else {
            var valueMatch = /^[^\s>]*/.exec(source.slice(cursor));
            attrValue = valueMatch[0];
            cursor += valueMatch[0].length;
            if (attrValue.charAt(attrValue.length - 1) === '/' &&
                source.charAt(cursor) === '>') {
              attrValue = attrValue.slice(0, -1);
              selfClosing = true;
            }
          }
        }
        var duplicate = false;
        for (var d = 0; d < attributes.length; d++) {
          if (attributes[d].name === attrName) {
            duplicate = true;
            break;
          }
        }
        if (!duplicate) {
          attributes.push({
            name: attrName,
            value: decodeEntities(attrValue)
          });
        }
      }
      position = cursor;
      closeImpliedFor(tag);
      var element = createElementNode(tag, doc);
      element.attributes = attributes;
      var styleAttr = getAttributeValue(element, 'style');
      if (styleAttr !== null) {
        element._styleDecls = parseStyleText(styleAttr);
      }
      if (getAttributeValue(element, 'checked') !== null) {
        element._checked = true;
      }
      if (getAttributeValue(element, 'selected') !== null) {
        element._selected = true;
      }
      element.parentNode = currentParent();
      currentParent().childNodes.push(element);
      if (VOID_SET[tag] || selfClosing) {
        continue;
      }
      if (RAW_TEXT_SET[tag] || RCDATA_SET[tag]) {
        var closePattern = new RegExp('</' + tag + '\\s*>', 'i');
        var rest = source.slice(position);
        var closeMatch = closePattern.exec(rest);
        var rawText = closeMatch
          ? rest.slice(0, closeMatch.index)
          : rest;
        if (rawText !== '') {
          var rawNode = createTextNodeImpl(
            RCDATA_SET[tag] ? decodeEntities(rawText) : rawText,
            doc
          );
          rawNode.parentNode = element;
          element.childNodes.push(rawNode);
        }
        position = closeMatch
          ? position + closeMatch.index + closeMatch[0].length
          : length;
        continue;
      }
      stack.push(element);
    }
    return fragment;
  }

  function nodesFromParseResult(result, doc) {
    if (result === null || result === undefined) {
      return [];
    }
    if (typeof result === 'string') {
      return parseFragmentFallback(result, doc).childNodes.slice();
    }
    if (Array.isArray(result)) {
      return result.filter(isNode);
    }
    if (isNode(result)) {
      if (result.nodeType === NODE_TYPE.DOCUMENT_FRAGMENT_NODE ||
          result.nodeType === NODE_TYPE.DOCUMENT_NODE) {
        var children = result.childNodes.slice();
        result.childNodes = [];
        for (var i = 0; i < children.length; i++) {
          children[i].parentNode = null;
        }
        return children;
      }
      return [result];
    }
    if (result && Array.isArray(result.childNodes)) {
      return result.childNodes.slice();
    }
    return [];
  }

  function parseHtmlToNodes(html, element) {
    var doc = ownerDocumentOf(element);
    if (B.html && typeof B.html.parseFragment === 'function') {
      var parsed = B.html.parseFragment(
        toStringValue(html),
        element ? element.localName : undefined
      );
      var nodes = nodesFromParseResult(parsed, doc);
      for (var i = 0; i < nodes.length; i++) {
        if (doc) {
          adoptSubtree(nodes[i], doc);
        }
        ensureNodeApi(nodes[i]);
      }
      return nodes;
    }
    return parseFragmentFallback(
      html,
      doc,
      element ? element.localName : undefined
    ).childNodes.slice();
  }

  function ensureNodeApi(node) {
    walkNodes(node, function (current) {
      if (!current._listeners) {
        current._listeners = {};
      }
      if (!current._onHandlers) {
        current._onHandlers = {};
      }
      if (!Array.isArray(current.attributes)) {
        current.attributes = [];
      }
      if (!Array.isArray(current._styleDecls)) {
        current._styleDecls = [];
        var styleAttr = isElementNode(current)
          ? getAttributeValue(current, 'style')
          : null;
        if (styleAttr !== null) {
          current._styleDecls = parseStyleText(styleAttr);
        }
      }
      if (current._box === undefined) {
        current._box = null;
      }
      if (current._computed === undefined) {
        current._computed = null;
      }
      if (current._specified === undefined) {
        current._specified = null;
      }
      var proto = Object.getPrototypeOf(current);
      var hasApi = proto && typeof proto.appendChild === 'function';
      if (!hasApi) {
        var replacement;
        if (current.nodeType === NODE_TYPE.ELEMENT_NODE) {
          replacement = prototypeForTag(current.localName || 'div');
        } else if (current.nodeType === NODE_TYPE.TEXT_NODE) {
          replacement = TextProto;
        } else if (current.nodeType === NODE_TYPE.COMMENT_NODE) {
          replacement = CommentProto;
        } else if (current.nodeType ===
                   NODE_TYPE.DOCUMENT_FRAGMENT_NODE) {
          replacement = DocumentFragmentProto;
        } else if (current.nodeType === NODE_TYPE.DOCUMENT_NODE) {
          replacement = DocumentProto;
        } else {
          replacement = NodeProto;
        }
        Object.setPrototypeOf(current, replacement);
      }
    });
    return node;
  }

  function replaceChildrenWithNodes(element, nodes) {
    var removed = element.childNodes.slice();
    for (var i = 0; i < removed.length; i++) {
      removed[i].parentNode = null;
    }
    element.childNodes = [];
    var added = [];
    for (var n = 0; n < nodes.length; n++) {
      var node = nodes[n];
      if (node.parentNode) {
        detachFromParent(node);
      }
      node.parentNode = element;
      element.childNodes.push(node);
      added.push(node);
    }
    mutated(element, {
      type: 'childList',
      addedNodes: added,
      removedNodes: removed
    });
  }

  defineAccessor(ElementProto, 'innerHTML',
    function () {
      if (B.html && typeof B.html.innerHTML === 'function') {
        var delegated = B.html.innerHTML(this);
        if (typeof delegated === 'string') {
          return delegated;
        }
      }
      if (B.html && typeof B.html.serialize === 'function') {
        var parts = [];
        var allStrings = true;
        for (var i = 0; i < this.childNodes.length; i++) {
          var piece = B.html.serialize(this.childNodes[i]);
          if (typeof piece !== 'string') {
            allStrings = false;
            break;
          }
          parts.push(piece);
        }
        if (allStrings) {
          return parts.join('');
        }
      }
      return serializeInnerFallback(this);
    },
    function (value) {
      if (VOID_SET[this.localName]) {
        return;
      }
      var nodes = parseHtmlToNodes(toStringValue(value), this);
      replaceChildrenWithNodes(this, nodes);
    }
  );

  defineAccessor(ElementProto, 'outerHTML',
    function () {
      if (B.html && typeof B.html.outerHTML === 'function') {
        var delegated = B.html.outerHTML(this);
        if (typeof delegated === 'string') {
          return delegated;
        }
      }
      if (B.html && typeof B.html.serialize === 'function') {
        var serialized = B.html.serialize(this);
        if (typeof serialized === 'string') {
          return serialized;
        }
      }
      return serializeNodeFallback(this);
    },
    function (value) {
      if (!this.parentNode) {
        return;
      }
      var parent = this.parentNode;
      var reference = this.nextSibling;
      var nodes = parseHtmlToNodes(toStringValue(value), parent);
      removeNodeFrom(parent, this);
      for (var i = 0; i < nodes.length; i++) {
        insertNode(parent, nodes[i], reference);
      }
    }
  );

  function collectInnerText(node, lines, state) {
    if (node.nodeType === NODE_TYPE.TEXT_NODE) {
      var parent = node.parentNode;
      var preserve = parent && isElementNode(parent) &&
        (parent.localName === 'pre' || parent.localName === 'textarea');
      var text = toStringValue(node.data);
      state.current += preserve ? text : collapseWhitespace(text);
      return;
    }
    if (node.nodeType !== NODE_TYPE.ELEMENT_NODE) {
      var kids = node.childNodes || [];
      for (var k = 0; k < kids.length; k++) {
        collectInnerText(kids[k], lines, state);
      }
      return;
    }
    var tag = node.localName;
    if (tag === 'script' || tag === 'style' || tag === 'noscript' ||
        tag === 'template' || tag === 'head') {
      return;
    }
    var display = '';
    if (node._computed && node._computed.display) {
      display = toStringValue(node._computed.display);
    } else {
      display = getDeclValue(node._styleDecls, 'display');
    }
    if (display === 'none' || node.hidden) {
      return;
    }
    if (tag === 'br') {
      lines.push(state.current);
      state.current = '';
      return;
    }
    var isBlock = !!BLOCK_SET[tag] || display === 'block' ||
      display === 'flex' || display === 'grid' ||
      display === 'list-item' || display === 'table';
    if (isBlock && trimString(state.current) !== '') {
      lines.push(state.current);
      state.current = '';
    }
    if (tag === 'li') {
      state.current += '• ';
    }
    var children = node.childNodes;
    for (var i = 0; i < children.length; i++) {
      collectInnerText(children[i], lines, state);
    }
    if (isBlock) {
      lines.push(state.current);
      state.current = '';
    }
  }

  defineAccessor(HTMLElementProto, 'innerText',
    function () {
      var lines = [];
      var state = { current: '' };
      collectInnerText(this, lines, state);
      if (state.current !== '') {
        lines.push(state.current);
      }
      return lines.map(function (line) {
        return line.replace(/[ \t]+/g, ' ').replace(/^ | $/g, '');
      }).filter(function (line, index, all) {
        return line !== '' || (index > 0 && all[index - 1] !== '');
      }).join('\n').replace(/^\n+|\n+$/g, '');
    },
    function (value) {
      var text = toStringValue(value);
      var doc = ownerDocumentOf(this);
      var nodes = [];
      var parts = text.split(/\r\n|\r|\n/);
      for (var i = 0; i < parts.length; i++) {
        if (i > 0) {
          nodes.push(createElementNode('br', doc));
        }
        if (parts[i] !== '') {
          nodes.push(createTextNodeImpl(parts[i], doc));
        }
      }
      replaceChildrenWithNodes(this, nodes);
    }
  );

  defineMethod(ElementProto, 'insertAdjacentHTML', function (
    position, html
  ) {
    var where = toStringValue(position).toLowerCase();
    var nodes = parseHtmlToNodes(toStringValue(html), this);
    var i;
    if (where === 'beforebegin') {
      if (!this.parentNode) {
        return;
      }
      for (i = 0; i < nodes.length; i++) {
        insertNode(this.parentNode, nodes[i], this);
      }
    } else if (where === 'afterbegin') {
      var reference = this.firstChild;
      for (i = 0; i < nodes.length; i++) {
        insertNode(this, nodes[i], reference);
      }
    } else if (where === 'beforeend') {
      for (i = 0; i < nodes.length; i++) {
        insertNode(this, nodes[i], null);
      }
    } else if (where === 'afterend') {
      if (!this.parentNode) {
        return;
      }
      var next = this.nextSibling;
      for (i = 0; i < nodes.length; i++) {
        insertNode(this.parentNode, nodes[i], next);
      }
    } else {
      throw syntaxError('不合法的插入位置：' + position);
    }
  });

  defineMethod(ElementProto, 'insertAdjacentText', function (
    position, text
  ) {
    var node = createTextNodeImpl(
      toStringValue(text),
      ownerDocumentOf(this)
    );
    this.insertAdjacentElement(position, node);
  });

  defineMethod(ElementProto, 'insertAdjacentElement', function (
    position, element
  ) {
    var where = toStringValue(position).toLowerCase();
    if (!isElementNode(element)) {
      throw new TypeError('insertAdjacentElement 需要元素節點');
    }
    if (where === 'beforebegin') {
      if (!this.parentNode) {
        return null;
      }
      insertNode(this.parentNode, element, this);
    } else if (where === 'afterbegin') {
      insertNode(this, element, this.firstChild);
    } else if (where === 'beforeend') {
      insertNode(this, element, null);
    } else if (where === 'afterend') {
      if (!this.parentNode) {
        return null;
      }
      insertNode(this.parentNode, element, this.nextSibling);
    } else {
      throw syntaxError('不合法的插入位置：' + position);
    }
    return element;
  });

  defineAccessor(ElementProto, 'shadowRoot', function () {
    return this._shadowRoot || null;
  });

  defineMethod(ElementProto, 'attachShadow', function (init) {
    if (this._shadowRoot) {
      throw domError('NotSupportedError', '此元素已有 shadow root');
    }
    var root = createFragmentImpl(ownerDocumentOf(this));
    root.host = this;
    root.mode = init && init.mode === 'closed' ? 'closed' : 'open';
    this._shadowRoot = root;
    return root;
  });

  defineMethod(ElementProto, 'getRootNode', function () {
    return rootOf(this);
  });

  /* ================================================================
   * 八、選擇器（委派 B.css 或 fallback 引擎）
   * ================================================================ */

  function getElementsByTagNameImpl(root, tag) {
    var wanted = toStringValue(tag).toLowerCase();
    var elements = descendantElements(root, false);
    if (wanted === '*') {
      return makeCollection(elements);
    }
    return makeCollection(elements.filter(function (element) {
      return element.localName === wanted;
    }));
  }

  function getElementsByClassNameImpl(root, names) {
    var wanted = splitTokens(names);
    if (wanted.length === 0) {
      return makeCollection([]);
    }
    return makeCollection(descendantElements(root, false).filter(
      function (element) {
        var tokens = classTokens(element);
        for (var i = 0; i < wanted.length; i++) {
          if (tokens.indexOf(wanted[i]) === -1) {
            return false;
          }
        }
        return true;
      }
    ));
  }

  function getElementsByNameImpl(root, name) {
    var wanted = toStringValue(name);
    return makeCollection(descendantElements(root, false).filter(
      function (element) {
        return getAttributeValue(element, 'name') === wanted;
      }
    ));
  }

  function splitSelectorGroups(selector) {
    var groups = [];
    var depth = 0;
    var quote = '';
    var current = '';
    var text = toStringValue(selector);
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (quote) {
        current += ch;
        if (ch === quote && text.charAt(i - 1) !== '\\') {
          quote = '';
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        current += ch;
        continue;
      }
      if (ch === '(' || ch === '[') {
        depth++;
      }
      if (ch === ')' || ch === ']') {
        depth--;
        if (depth < 0) {
          throw syntaxError('選擇器括號不配對：' + selector);
        }
      }
      if (ch === ',' && depth === 0) {
        groups.push(trimString(current));
        current = '';
        continue;
      }
      current += ch;
    }
    if (depth !== 0 || quote) {
      throw syntaxError('選擇器不完整：' + selector);
    }
    groups.push(trimString(current));
    for (var g = 0; g < groups.length; g++) {
      if (groups[g] === '') {
        throw syntaxError('選擇器不可為空');
      }
    }
    return groups;
  }

  function readIdentifier(text, start) {
    var index = start;
    var out = '';
    while (index < text.length) {
      var ch = text.charAt(index);
      if (ch === '\\') {
        var hex = /^[0-9a-fA-F]{1,6}\s?/.exec(text.slice(index + 1));
        if (hex) {
          out += String.fromCharCode(parseInt(hex[0], 16));
          index += 1 + hex[0].length;
        } else if (index + 1 < text.length) {
          out += text.charAt(index + 1);
          index += 2;
        } else {
          index++;
        }
        continue;
      }
      if (/[a-zA-Z0-9_-]/.test(ch) || ch.charCodeAt(0) >= 128) {
        out += ch;
        index++;
        continue;
      }
      break;
    }
    return { value: out, next: index };
  }

  function readBalanced(text, start, open, close) {
    var depth = 0;
    var quote = '';
    for (var i = start; i < text.length; i++) {
      var ch = text.charAt(i);
      if (quote) {
        if (ch === quote && text.charAt(i - 1) !== '\\') {
          quote = '';
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === open) {
        depth++;
      }
      if (ch === close) {
        depth--;
        if (depth === 0) {
          return {
            value: text.slice(start + 1, i),
            next: i + 1
          };
        }
      }
    }
    throw syntaxError('選擇器括號不配對：' + text);
  }

  function parseAttributeSelector(body) {
    var match = /^\s*([a-zA-Z_][a-zA-Z0-9_.-]*)\s*(?:(~=|\|=|\^=|\$=|\*=|=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))\s*([iIsS])?)?\s*$/
      .exec(body);
    if (!match) {
      throw syntaxError('不合法的屬性選擇器：[' + body + ']');
    }
    var value = match[3] !== undefined
      ? match[3]
      : (match[4] !== undefined ? match[4] : match[5]);
    return {
      name: match[1].toLowerCase(),
      operator: match[2] || null,
      value: value === undefined ? null : value,
      insensitive: !!match[6] && match[6].toLowerCase() === 'i'
    };
  }

  function parseCompoundSelector(text, start) {
    var compound = {
      tag: null,
      id: null,
      classes: [],
      attributes: [],
      pseudos: []
    };
    var index = start;
    var consumed = false;
    if (text.charAt(index) === '*') {
      compound.tag = '*';
      index++;
      consumed = true;
    } else if (/[a-zA-Z_]/.test(text.charAt(index))) {
      var tagRead = readIdentifier(text, index);
      compound.tag = tagRead.value.toLowerCase();
      index = tagRead.next;
      consumed = true;
      if (text.charAt(index) === '|') {
        var localRead = readIdentifier(text, index + 1);
        if (localRead.value) {
          compound.tag = localRead.value.toLowerCase();
          index = localRead.next;
        }
      }
    }
    while (index < text.length) {
      var ch = text.charAt(index);
      if (ch === '#') {
        var idRead = readIdentifier(text, index + 1);
        if (!idRead.value) {
          throw syntaxError('id 選擇器缺少名稱');
        }
        compound.id = idRead.value;
        index = idRead.next;
        consumed = true;
      } else if (ch === '.') {
        var classRead = readIdentifier(text, index + 1);
        if (!classRead.value) {
          throw syntaxError('class 選擇器缺少名稱');
        }
        compound.classes.push(classRead.value);
        index = classRead.next;
        consumed = true;
      } else if (ch === '[') {
        var attrRead = readBalanced(text, index, '[', ']');
        compound.attributes.push(parseAttributeSelector(attrRead.value));
        index = attrRead.next;
        consumed = true;
      } else if (ch === ':') {
        var pseudoStart = index;
        index++;
        var isElement = false;
        if (text.charAt(index) === ':') {
          isElement = true;
          index++;
        }
        var pseudoRead = readIdentifier(text, index);
        if (!pseudoRead.value) {
          throw syntaxError('偽類選擇器缺少名稱');
        }
        index = pseudoRead.next;
        var argument = null;
        if (text.charAt(index) === '(') {
          var argRead = readBalanced(text, index, '(', ')');
          argument = argRead.value;
          index = argRead.next;
        }
        compound.pseudos.push({
          name: pseudoRead.value.toLowerCase(),
          argument: argument,
          isElement: isElement,
          source: text.slice(pseudoStart, index)
        });
        consumed = true;
      } else {
        break;
      }
    }
    if (!consumed) {
      throw syntaxError('不合法的選擇器片段：' + text.slice(start));
    }
    return { compound: compound, next: index };
  }

  function parseSelectorGroup(text) {
    var sequence = [];
    var index = 0;
    var combinator = null;
    var source = trimString(text);
    while (index < source.length) {
      var sawSpace = false;
      while (index < source.length && /\s/.test(source.charAt(index))) {
        sawSpace = true;
        index++;
      }
      if (index >= source.length) {
        break;
      }
      var ch = source.charAt(index);
      if (ch === '>' || ch === '+' || ch === '~') {
        if (sequence.length === 0 || combinator !== null) {
          throw syntaxError('組合子位置不正確：' + text);
        }
        combinator = ch;
        index++;
        continue;
      }
      if (sequence.length > 0 && combinator === null) {
        if (!sawSpace) {
          throw syntaxError('選擇器片段之間缺少組合子：' + text);
        }
        combinator = ' ';
      }
      var parsed = parseCompoundSelector(source, index);
      sequence.push({
        combinator: sequence.length === 0 ? null : combinator,
        compound: parsed.compound
      });
      combinator = null;
      index = parsed.next;
    }
    if (sequence.length === 0 || combinator !== null) {
      throw syntaxError('不合法的選擇器：' + text);
    }
    return sequence;
  }

  function parseSelector(selector) {
    return splitSelectorGroups(selector).map(parseSelectorGroup);
  }

  function elementSiblings(element) {
    if (!element.parentNode) {
      return [element];
    }
    return element.parentNode.childNodes.filter(function (node) {
      return node.nodeType === NODE_TYPE.ELEMENT_NODE;
    });
  }

  function parseNth(argument) {
    var text = toStringValue(argument).replace(/\s+/g, '').toLowerCase();
    var ofIndex = text.indexOf('of');
    if (ofIndex !== -1) {
      text = text.slice(0, ofIndex);
    }
    if (text === 'odd') {
      return { a: 2, b: 1 };
    }
    if (text === 'even') {
      return { a: 2, b: 0 };
    }
    if (/^[+-]?[0-9]+$/.test(text)) {
      return { a: 0, b: parseInt(text, 10) };
    }
    var match = /^([+-]?[0-9]*)n([+-][0-9]+)?$/.exec(text);
    if (!match) {
      throw syntaxError('不合法的 nth 表達式：' + argument);
    }
    var aText = match[1];
    var a = aText === '' || aText === '+'
      ? 1
      : (aText === '-' ? -1 : parseInt(aText, 10));
    var b = match[2] ? parseInt(match[2], 10) : 0;
    return { a: a, b: b };
  }

  function nthMatches(position, nth) {
    if (nth.a === 0) {
      return position === nth.b;
    }
    var diff = position - nth.b;
    if (nth.a > 0) {
      return diff >= 0 && diff % nth.a === 0;
    }
    return diff <= 0 && diff % nth.a === 0;
  }

  function isDisabledForSelector(element) {
    if (FORM_CONTROL_SET[element.localName] ||
        element.localName === 'option' ||
        element.localName === 'optgroup') {
      if (getAttributeValue(element, 'disabled') !== null) {
        return true;
      }
    }
    var current = element.parentElement;
    while (current) {
      if (current.localName === 'fieldset' &&
          getAttributeValue(current, 'disabled') !== null) {
        var legend = null;
        for (var i = 0; i < current.childNodes.length; i++) {
          if (isElementNode(current.childNodes[i]) &&
              current.childNodes[i].localName === 'legend') {
            legend = current.childNodes[i];
            break;
          }
        }
        if (!legend || !legend.contains(element)) {
          return true;
        }
      }
      if (current.localName === 'optgroup' &&
          getAttributeValue(current, 'disabled') !== null) {
        return true;
      }
      current = current.parentElement;
    }
    return false;
  }

  function matchesPseudo(element, pseudo, scope) {
    var name = pseudo.name;
    var siblings;
    var position;
    if (pseudo.isElement) {
      return true;
    }
    switch (name) {
      case 'root':
        return !!element.parentNode &&
          element.parentNode.nodeType === NODE_TYPE.DOCUMENT_NODE;
      case 'scope':
        return element === scope;
      case 'empty':
        return element.childNodes.every(function (node) {
          return node.nodeType !== NODE_TYPE.ELEMENT_NODE &&
            !(node.nodeType === NODE_TYPE.TEXT_NODE &&
              toStringValue(node.data) !== '');
        });
      case 'first-child':
        return elementSiblings(element)[0] === element;
      case 'last-child':
        siblings = elementSiblings(element);
        return siblings[siblings.length - 1] === element;
      case 'only-child':
        return elementSiblings(element).length === 1;
      case 'first-of-type':
        return elementSiblings(element).filter(function (node) {
          return node.localName === element.localName;
        })[0] === element;
      case 'last-of-type':
        siblings = elementSiblings(element).filter(function (node) {
          return node.localName === element.localName;
        });
        return siblings[siblings.length - 1] === element;
      case 'only-of-type':
        return elementSiblings(element).filter(function (node) {
          return node.localName === element.localName;
        }).length === 1;
      case 'nth-child':
        position = elementSiblings(element).indexOf(element) + 1;
        return nthMatches(position, parseNth(pseudo.argument));
      case 'nth-last-child':
        siblings = elementSiblings(element);
        position = siblings.length - siblings.indexOf(element);
        return nthMatches(position, parseNth(pseudo.argument));
      case 'nth-of-type':
        siblings = elementSiblings(element).filter(function (node) {
          return node.localName === element.localName;
        });
        position = siblings.indexOf(element) + 1;
        return nthMatches(position, parseNth(pseudo.argument));
      case 'nth-last-of-type':
        siblings = elementSiblings(element).filter(function (node) {
          return node.localName === element.localName;
        });
        position = siblings.length - siblings.indexOf(element);
        return nthMatches(position, parseNth(pseudo.argument));
      case 'not':
        return !matchesSelectorListFallback(
          element, pseudo.argument, scope
        );
      case 'is':
      case 'where':
      case 'matches':
      case 'any':
        return matchesSelectorListFallback(
          element, pseudo.argument, scope
        );
      case 'has':
        return hasRelativeMatch(element, pseudo.argument);
      case 'checked':
        return element.checked === true || element.selected === true;
      case 'disabled':
        return isDisabledForSelector(element);
      case 'enabled':
        return (FORM_CONTROL_SET[element.localName] ||
          element.localName === 'option' ||
          element.localName === 'optgroup' ||
          element.localName === 'a') &&
          !isDisabledForSelector(element);
      case 'required':
        return getAttributeValue(element, 'required') !== null;
      case 'optional':
        return (element.localName === 'input' ||
          element.localName === 'select' ||
          element.localName === 'textarea') &&
          getAttributeValue(element, 'required') === null;
      case 'read-only':
        return getAttributeValue(element, 'readonly') !== null ||
          !(element.localName === 'input' ||
            element.localName === 'textarea' ||
            element.isContentEditable);
      case 'read-write':
        return (element.localName === 'input' ||
          element.localName === 'textarea' ||
          element.isContentEditable) &&
          getAttributeValue(element, 'readonly') === null;
      case 'link':
      case 'any-link':
        return (element.localName === 'a' ||
          element.localName === 'area') &&
          getAttributeValue(element, 'href') !== null;
      case 'visited':
      case 'target':
      case 'hover':
      case 'active':
        return false;
      case 'focus':
      case 'focus-visible':
        var doc = ownerDocumentOf(element);
        return !!doc && doc.activeElement === element;
      case 'focus-within':
        var focusDoc = ownerDocumentOf(element);
        return !!focusDoc && !!focusDoc.activeElement &&
          element.contains(focusDoc.activeElement);
      case 'lang':
        var wantedLang = trimString(pseudo.argument).toLowerCase();
        var current = element;
        while (current && isElementNode(current)) {
          var lang = getAttributeValue(current, 'lang');
          if (lang) {
            var lowerLang = lang.toLowerCase();
            return lowerLang === wantedLang ||
              lowerLang.indexOf(wantedLang + '-') === 0;
          }
          current = current.parentElement;
        }
        return false;
      case 'dir':
        var wantedDir = trimString(pseudo.argument).toLowerCase();
        var dirNode = element;
        while (dirNode && isElementNode(dirNode)) {
          var dir = getAttributeValue(dirNode, 'dir');
          if (dir) {
            return dir.toLowerCase() === wantedDir;
          }
          dirNode = dirNode.parentElement;
        }
        return wantedDir === 'ltr';
      case 'defined':
        return true;
      case 'host':
        return false;
      case 'default':
        return (element.localName === 'input' &&
          getAttributeValue(element, 'checked') !== null) ||
          (element.localName === 'option' &&
            getAttributeValue(element, 'selected') !== null);
      case 'indeterminate':
        return element.localName === 'input' &&
          element.indeterminate === true;
      case 'placeholder-shown':
        return (element.localName === 'input' ||
          element.localName === 'textarea') &&
          getAttributeValue(element, 'placeholder') !== null &&
          toStringValue(element.value) === '';
      case 'valid':
        return typeof element.checkValidity !== 'function' ||
          element.checkValidity();
      case 'invalid':
        return typeof element.checkValidity === 'function' &&
          !element.checkValidity();
      case 'in-range':
      case 'out-of-range':
        return false;
      case 'autofill':
        return false;
      case 'open':
        return getAttributeValue(element, 'open') !== null;
      case 'modal':
        return false;
      case 'fullscreen':
        return false;
      case 'paused':
      case 'playing':
      case 'muted':
      case 'locked':
      case 'seeking':
      case 'buffering':
      case 'stalled':
        return false;
      default:
        throw syntaxError('不支援的偽類：:' + name);
    }
  }

  function hasRelativeMatch(element, argument) {
    var text = trimString(argument);
    var combinator = ' ';
    if (text.charAt(0) === '>' || text.charAt(0) === '+' ||
        text.charAt(0) === '~') {
      combinator = text.charAt(0);
      text = trimString(text.slice(1));
    }
    var candidates;
    if (combinator === '>') {
      candidates = element.children.slice();
    } else if (combinator === '+') {
      candidates = element.nextElementSibling
        ? [element.nextElementSibling]
        : [];
    } else if (combinator === '~') {
      candidates = [];
      var sibling = element.nextElementSibling;
      while (sibling) {
        candidates.push(sibling);
        sibling = sibling.nextElementSibling;
      }
    } else {
      candidates = descendantElements(element, false);
    }
    for (var i = 0; i < candidates.length; i++) {
      if (matchesSelectorListFallback(candidates[i], text, element)) {
        return true;
      }
    }
    return false;
  }

  function matchesCompound(element, compound, scope) {
    if (!isElementNode(element)) {
      return false;
    }
    if (compound.tag && compound.tag !== '*' &&
        element.localName !== compound.tag) {
      return false;
    }
    if (compound.id !== null &&
        getAttributeValue(element, 'id') !== compound.id) {
      return false;
    }
    if (compound.classes.length > 0) {
      var tokens = classTokens(element);
      for (var c = 0; c < compound.classes.length; c++) {
        if (tokens.indexOf(compound.classes[c]) === -1) {
          return false;
        }
      }
    }
    for (var a = 0; a < compound.attributes.length; a++) {
      var attr = compound.attributes[a];
      var actual = getAttributeValue(element, attr.name);
      if (actual === null) {
        return false;
      }
      if (attr.operator) {
        var left = attr.insensitive ? actual.toLowerCase() : actual;
        var right = attr.insensitive
          ? toStringValue(attr.value).toLowerCase()
          : toStringValue(attr.value);
        if (attr.operator === '=' && left !== right) {
          return false;
        }
        if (attr.operator === '~=' &&
            splitTokens(left).indexOf(right) === -1) {
          return false;
        }
        if (attr.operator === '|=' &&
            left !== right && left.indexOf(right + '-') !== 0) {
          return false;
        }
        if (attr.operator === '^=' &&
            (right === '' || left.indexOf(right) !== 0)) {
          return false;
        }
        if (attr.operator === '$=' &&
            (right === '' ||
             left.slice(left.length - right.length) !== right)) {
          return false;
        }
        if (attr.operator === '*=' &&
            (right === '' || left.indexOf(right) === -1)) {
          return false;
        }
      }
    }
    for (var p = 0; p < compound.pseudos.length; p++) {
      if (!matchesPseudo(element, compound.pseudos[p], scope)) {
        return false;
      }
    }
    return true;
  }

  function matchesSequence(element, sequence, index, scope) {
    var part = sequence[index];
    if (!matchesCompound(element, part.compound, scope)) {
      return false;
    }
    if (index === 0) {
      return true;
    }
    var combinator = part.combinator;
    if (combinator === '>') {
      var parent = element.parentElement;
      return !!parent &&
        matchesSequence(parent, sequence, index - 1, scope);
    }
    if (combinator === '+') {
      var previous = element.previousElementSibling;
      return !!previous &&
        matchesSequence(previous, sequence, index - 1, scope);
    }
    if (combinator === '~') {
      var sibling = element.previousElementSibling;
      while (sibling) {
        if (matchesSequence(sibling, sequence, index - 1, scope)) {
          return true;
        }
        sibling = sibling.previousElementSibling;
      }
      return false;
    }
    var ancestor = element.parentElement;
    while (ancestor) {
      if (matchesSequence(ancestor, sequence, index - 1, scope)) {
        return true;
      }
      ancestor = ancestor.parentElement;
    }
    return false;
  }

  function matchesSelectorListFallback(element, selector, scope) {
    var groups = parseSelector(selector);
    for (var i = 0; i < groups.length; i++) {
      if (matchesSequence(
        element, groups[i], groups[i].length - 1, scope || element
      )) {
        return true;
      }
    }
    return false;
  }

  function queryAllFallback(root, selector) {
    var groups = parseSelector(selector);
    var scope = isElementNode(root) ? root : null;
    var candidates = descendantElements(root, false);
    return candidates.filter(function (element) {
      for (var i = 0; i < groups.length; i++) {
        if (matchesSequence(
          element, groups[i], groups[i].length - 1, scope
        )) {
          return true;
        }
      }
      return false;
    });
  }

  function querySelectorAllImpl(root, selector) {
    var text = toStringValue(selector);
    if (trimString(text) === '') {
      throw syntaxError('選擇器不可為空');
    }
    if (B.css && typeof B.css.queryAll === 'function') {
      var delegated = B.css.queryAll(root, text);
      if (delegated && typeof delegated.length === 'number') {
        return Array.prototype.slice.call(delegated);
      }
      if (Array.isArray(delegated)) {
        return delegated.slice();
      }
    }
    if (!isNode(root)) {
      return [];
    }
    return queryAllFallback(root, text);
  }

  function matchesSelectorImpl(element, selector) {
    var text = toStringValue(selector);
    if (B.css && typeof B.css.matchesSelector === 'function') {
      return !!B.css.matchesSelector(element, text);
    }
    if (!isElementNode(element)) {
      return false;
    }
    return matchesSelectorListFallback(element, text, element);
  }

  defineMethod(ElementProto, 'matches', function (selector) {
    return matchesSelectorImpl(this, selector);
  });

  defineMethod(ElementProto, 'webkitMatchesSelector', function (selector) {
    return matchesSelectorImpl(this, selector);
  });

  defineMethod(ElementProto, 'closest', function (selector) {
    var current = this;
    while (current) {
      if (isElementNode(current) &&
          matchesSelectorImpl(current, selector)) {
        return current;
      }
      current = current.parentElement;
    }
    return null;
  });

  /* ================================================================
   * 九、事件派送與 on<event> 屬性
   * ================================================================ */

  function normalizeListenerOptions(options) {
    if (typeof options === 'boolean') {
      return { capture: options, once: false, passive: false };
    }
    var opts = options || {};
    return {
      capture: !!opts.capture,
      once: !!opts.once,
      passive: !!opts.passive,
      signal: opts.signal || null
    };
  }

  function listenerList(node, type, create) {
    if (!node._listeners) {
      node._listeners = {};
    }
    if (!node._listeners[type] && create) {
      node._listeners[type] = [];
    }
    return node._listeners[type] || null;
  }

  function addEventListenerImpl(node, type, listener, options) {
    var name = toStringValue(type);
    if (!name || !listener) {
      return;
    }
    if (typeof listener !== 'function' &&
        typeof listener.handleEvent !== 'function') {
      return;
    }
    var opts = normalizeListenerOptions(options);
    if (opts.signal && opts.signal.aborted) {
      return;
    }
    var list = listenerList(node, name, true);
    for (var i = 0; i < list.length; i++) {
      if (list[i].listener === listener &&
          list[i].capture === opts.capture &&
          !list[i].isHandler) {
        return;
      }
    }
    var entry = {
      listener: listener,
      capture: opts.capture,
      once: opts.once,
      passive: opts.passive,
      isHandler: false
    };
    list.push(entry);
    if (opts.signal &&
        typeof opts.signal.addEventListener === 'function') {
      opts.signal.addEventListener('abort', function () {
        removeEventListenerImpl(node, name, listener, opts);
      }, { once: true });
    }
  }

  function removeEventListenerImpl(node, type, listener, options) {
    var name = toStringValue(type);
    var opts = normalizeListenerOptions(options);
    var list = listenerList(node, name, false);
    if (!list) {
      return;
    }
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i].listener === listener &&
          list[i].capture === opts.capture &&
          !list[i].isHandler) {
        list.splice(i, 1);
      }
    }
    if (list.length === 0) {
      delete node._listeners[name];
    }
  }

  function setEventHandler(node, type, handler) {
    if (!node._onHandlers) {
      node._onHandlers = {};
    }
    var list = listenerList(node, type, true);
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i].isHandler) {
        list.splice(i, 1);
      }
    }
    if (typeof handler === 'function') {
      node._onHandlers[type] = handler;
      list.push({
        listener: handler,
        capture: false,
        once: false,
        passive: false,
        isHandler: true
      });
    } else {
      node._onHandlers[type] = null;
      if (list.length === 0) {
        delete node._listeners[type];
      }
    }
  }

  function invokeListeners(node, event, phase) {
    var list = listenerList(node, event.type, false);
    if (!list || list.length === 0) {
      return;
    }
    var snapshot = list.slice();
    event.currentTarget = node;
    for (var i = 0; i < snapshot.length; i++) {
      if (event._stopImmediatePropagation) {
        break;
      }
      var entry = snapshot[i];
      var currentList = listenerList(node, event.type, false) || [];
      if (currentList.indexOf(entry) === -1) {
        continue;
      }
      if (phase === EVENT_PHASE.CAPTURING_PHASE && !entry.capture) {
        continue;
      }
      if (phase === EVENT_PHASE.BUBBLING_PHASE && entry.capture) {
        continue;
      }
      if (entry.once) {
        var index = currentList.indexOf(entry);
        if (index !== -1) {
          currentList.splice(index, 1);
        }
      }
      event._passive = !!entry.passive;
      try {
        if (typeof entry.listener === 'function') {
          var result = entry.listener.call(node, event);
          if (result === false && entry.isHandler) {
            event.preventDefault();
          }
        } else if (entry.listener &&
                   typeof entry.listener.handleEvent === 'function') {
          entry.listener.handleEvent(event);
        }
      } catch (err) {
        var doc = ownerDocumentOf(node);
        if (doc) {
          doc._lastListenerError = err;
        }
        if (typeof console !== 'undefined' && console.error) {
          console.error('事件監聽器錯誤（' + event.type + '）：', err);
        }
      }
      event._passive = false;
    }
  }

  function dispatchEventImpl(node, event) {
    if (!event || typeof event.type !== 'string' || event.type === '') {
      throw new TypeError('dispatchEvent 需要具有 type 的事件物件');
    }
    if (event._dispatching) {
      throw domError(
        'InvalidStateError',
        '事件正在派送中，不可重複派送'
      );
    }
    if (typeof event.preventDefault !== 'function') {
      var plain = createEvent(event.type, event);
      var keys = Object.keys(event);
      for (var k = 0; k < keys.length; k++) {
        plain[keys[k]] = event[keys[k]];
      }
      event = plain;
    }
    var path = [];
    var current = node;
    while (current) {
      path.push(current);
      current = current.parentNode;
    }
    event.target = node;
    event.srcElement = node;
    event._path = path.slice();
    event._dispatching = true;
    event._stopPropagation = false;
    event._stopImmediatePropagation = false;
    event.cancelBubble = false;
    try {
      var i;
      event.eventPhase = EVENT_PHASE.CAPTURING_PHASE;
      for (i = path.length - 1; i >= 1; i--) {
        if (event._stopPropagation) {
          break;
        }
        invokeListeners(path[i], event, EVENT_PHASE.CAPTURING_PHASE);
      }
      if (!event._stopPropagation) {
        event.eventPhase = EVENT_PHASE.AT_TARGET;
        invokeListeners(node, event, EVENT_PHASE.AT_TARGET);
      }
      if (event.bubbles && !event._stopPropagation) {
        event.eventPhase = EVENT_PHASE.BUBBLING_PHASE;
        for (i = 1; i < path.length; i++) {
          if (event._stopPropagation) {
            break;
          }
          invokeListeners(path[i], event, EVENT_PHASE.BUBBLING_PHASE);
        }
      }
    } finally {
      event.eventPhase = EVENT_PHASE.NONE;
      event.currentTarget = null;
      event._dispatching = false;
      event._path = [];
    }
    return !event.defaultPrevented;
  }

  defineMethod(NodeProto, 'addEventListener', function (
    type, listener, options
  ) {
    addEventListenerImpl(this, type, listener, options);
  });

  defineMethod(NodeProto, 'removeEventListener', function (
    type, listener, options
  ) {
    removeEventListenerImpl(this, type, listener, options);
  });

  defineMethod(NodeProto, 'dispatchEvent', function (event) {
    return dispatchEventImpl(this, event);
  });

  for (var eh = 0; eh < EVENT_HANDLER_PROPERTIES.length; eh++) {
    (function (type) {
      defineAccessor(NodeProto, 'on' + type,
        function () {
          return this._onHandlers && this._onHandlers[type]
            ? this._onHandlers[type]
            : null;
        },
        function (handler) {
          setEventHandler(this, type, handler);
        }
      );
    })(EVENT_HANDLER_PROPERTIES[eh]);
  }

  /* ================================================================
   * 十、表單屬性、驗證與互動
   * ================================================================ */

  function inputType(element) {
    return (getAttributeValue(element, 'type') || 'text').toLowerCase();
  }

  function optionElements(select) {
    return descendantElements(select, false).filter(function (element) {
      return element.localName === 'option';
    });
  }

  function optionValue(option) {
    var value = getAttributeValue(option, 'value');
    if (value !== null) {
      return value;
    }
    return normalizeWhitespace(textOfNode(option));
  }

  function isOptionSelected(option) {
    if (option._selected !== undefined) {
      return !!option._selected;
    }
    return getAttributeValue(option, 'selected') !== null;
  }

  function setOptionSelected(option, selected, silent) {
    option._selected = !!selected;
    var select = option.parentElement;
    while (select && select.localName !== 'select') {
      select = select.parentElement;
    }
    if (select && selected &&
        getAttributeValue(select, 'multiple') === null) {
      var options = optionElements(select);
      for (var i = 0; i < options.length; i++) {
        if (options[i] !== option) {
          options[i]._selected = false;
        }
      }
    }
    if (!silent) {
      mutated(option);
      if (select) {
        mutated(select);
      }
    }
  }

  function removeSelectOption(select, index) {
    var options = optionElements(select);
    var i = Number(index);
    if (!isFinite(i) || i < 0 || i >= options.length) {
      return;
    }
    var option = options[Math.floor(i)];
    if (option.parentNode) {
      removeNodeFrom(option.parentNode, option);
    }
  }

  function formOwner(element) {
    var formId = getAttributeValue(element, 'form');
    var doc = ownerDocumentOf(element);
    if (formId && doc) {
      var byId = getElementByIdImpl(doc, formId);
      if (byId && byId.localName === 'form') {
        return byId;
      }
    }
    var current = element.parentElement;
    while (current) {
      if (current.localName === 'form') {
        return current;
      }
      current = current.parentElement;
    }
    return null;
  }

  function formControls(form) {
    var doc = ownerDocumentOf(form);
    var root = doc || rootOf(form);
    return descendantElements(root, false).filter(function (element) {
      return FORM_CONTROL_SET[element.localName] &&
        formOwner(element) === form;
    });
  }

  function radioGroup(element) {
    var name = getAttributeValue(element, 'name');
    if (!name) {
      return [element];
    }
    var form = formOwner(element);
    var root = form || ownerDocumentOf(element) || rootOf(element);
    return descendantElements(root, true).filter(function (candidate) {
      return candidate.localName === 'input' &&
        inputType(candidate) === 'radio' &&
        getAttributeValue(candidate, 'name') === name &&
        formOwner(candidate) === form;
    });
  }

  function setCheckedImpl(element, checked) {
    var value = !!checked;
    element._checked = value;
    if (value && element.localName === 'input' &&
        inputType(element) === 'radio') {
      var group = radioGroup(element);
      for (var i = 0; i < group.length; i++) {
        if (group[i] !== element) {
          group[i]._checked = false;
        }
      }
    }
    mutated(element);
  }

  function getValueImpl(element) {
    var tag = element.localName;
    if (tag === 'select') {
      var options = optionElements(element);
      for (var i = 0; i < options.length; i++) {
        if (isOptionSelected(options[i])) {
          return optionValue(options[i]);
        }
      }
      return options.length > 0 &&
        getAttributeValue(element, 'multiple') === null
        ? optionValue(options[0])
        : '';
    }
    if (tag === 'option') {
      return optionValue(element);
    }
    if (tag === 'textarea') {
      return element._value !== undefined
        ? toStringValue(element._value)
        : textOfNode(element);
    }
    if (tag === 'input' || tag === 'button' || tag === 'output' ||
        tag === 'data' || tag === 'li' || tag === 'meter' ||
        tag === 'progress' || tag === 'param') {
      if (element._value !== undefined) {
        return toStringValue(element._value);
      }
      var attr = getAttributeValue(element, 'value');
      if (attr !== null) {
        return attr;
      }
      if (tag === 'input') {
        var type = inputType(element);
        if (type === 'checkbox' || type === 'radio') {
          return 'on';
        }
        if (type === 'color') {
          return '#000000';
        }
        if (type === 'range') {
          var min = parseNumberOr(getAttributeValue(element, 'min'), 0);
          var max = parseNumberOr(getAttributeValue(element, 'max'), 100);
          return formatCssNumber((min + max) / 2);
        }
      }
      return '';
    }
    return element._value;
  }

  function setValueImpl(element, value) {
    var tag = element.localName;
    var text = value === null || value === undefined
      ? ''
      : toStringValue(value);
    if (tag === 'select') {
      var options = optionElements(element);
      var matched = false;
      for (var i = 0; i < options.length; i++) {
        var isMatch = optionValue(options[i]) === text;
        if (isMatch && !matched) {
          options[i]._selected = true;
          matched = true;
        } else if (getAttributeValue(element, 'multiple') === null ||
                   isMatch) {
          options[i]._selected = false;
        }
      }
      element._value = matched ? text : '';
      mutated(element);
      return;
    }
    if (tag === 'option') {
      setAttributeImpl(element, 'value', text, false);
      return;
    }
    element._value = text;
    if (tag === 'input' && inputType(element) === 'file') {
      element._value = '';
      element.files = [];
    }
    mutated(element);
  }

  defineAccessor(HTMLElementProto, 'value',
    function () {
      return getValueImpl(this);
    },
    function (value) {
      setValueImpl(this, value);
    }
  );

  defineAccessor(HTMLElementProto, 'defaultValue',
    function () {
      if (this.localName === 'textarea') {
        return textOfNode(this);
      }
      var attr = getAttributeValue(this, 'value');
      return attr === null ? '' : attr;
    },
    function (value) {
      if (this.localName === 'textarea') {
        this.textContent = toStringValue(value);
      } else {
        setAttributeImpl(this, 'value', toStringValue(value), false);
      }
    }
  );

  defineAccessor(HTMLElementProto, 'checked',
    function () {
      if (this._checked !== undefined) {
        return !!this._checked;
      }
      return getAttributeValue(this, 'checked') !== null;
    },
    function (value) {
      setCheckedImpl(this, value);
    }
  );

  defineAccessor(HTMLElementProto, 'defaultChecked',
    function () {
      return getAttributeValue(this, 'checked') !== null;
    },
    function (value) {
      if (value) {
        setAttributeImpl(this, 'checked', '', false);
      } else {
        removeAttributeImpl(this, 'checked', false);
      }
    }
  );

  defineAccessor(HTMLElementProto, 'indeterminate',
    function () {
      return !!this._indeterminate;
    },
    function (value) {
      this._indeterminate = !!value;
      mutated(this);
    }
  );

  defineAccessor(HTMLElementProto, 'selected',
    function () {
      if (this.localName !== 'option') {
        return this._selected;
      }
      return isOptionSelected(this);
    },
    function (value) {
      if (this.localName === 'option') {
        setOptionSelected(this, value, false);
      } else {
        this._selected = !!value;
      }
    }
  );

  defineAccessor(HTMLElementProto, 'defaultSelected',
    function () {
      return getAttributeValue(this, 'selected') !== null;
    },
    function (value) {
      if (value) {
        setAttributeImpl(this, 'selected', '', false);
      } else {
        removeAttributeImpl(this, 'selected', false);
      }
    }
  );

  defineAccessor(HTMLElementProto, 'selectedIndex',
    function () {
      if (this.localName !== 'select') {
        return undefined;
      }
      var options = optionElements(this);
      for (var i = 0; i < options.length; i++) {
        if (isOptionSelected(options[i])) {
          return i;
        }
      }
      return options.length > 0 &&
        getAttributeValue(this, 'multiple') === null ? 0 : -1;
    },
    function (value) {
      if (this.localName !== 'select') {
        return;
      }
      var options = optionElements(this);
      var index = Number(value);
      for (var i = 0; i < options.length; i++) {
        options[i]._selected = i === index;
      }
      mutated(this);
    }
  );

  defineAccessor(HTMLElementProto, 'options', function () {
    if (this.localName === 'select' || this.localName === 'datalist') {
      return makeCollection(optionElements(this));
    }
    return undefined;
  });

  defineAccessor(HTMLElementProto, 'selectedOptions', function () {
    if (this.localName !== 'select') {
      return undefined;
    }
    return makeCollection(optionElements(this).filter(function (option) {
      return isOptionSelected(option);
    }));
  });

  defineAccessor(HTMLElementProto, 'form', function () {
    if (FORM_CONTROL_SET[this.localName] ||
        this.localName === 'fieldset' ||
        this.localName === 'object') {
      return formOwner(this);
    }
    return undefined;
  });

  defineAccessor(HTMLElementProto, 'elements', function () {
    if (this.localName === 'form' || this.localName === 'fieldset') {
      var controls = this.localName === 'form'
        ? formControls(this)
        : descendantElements(this, false).filter(function (element) {
            return FORM_CONTROL_SET[element.localName];
          });
      return makeCollection(controls);
    }
    return undefined;
  });

  defineAccessor(HTMLElementProto, 'length', function () {
    if (this.localName === 'select') {
      return optionElements(this).length;
    }
    if (this.localName === 'form') {
      return formControls(this).length;
    }
    return undefined;
  });

  defineAccessor(HTMLElementProto, 'labels', function () {
    if (!LABELABLE_SET[this.localName]) {
      return undefined;
    }
    var id = getAttributeValue(this, 'id');
    var root = ownerDocumentOf(this) || rootOf(this);
    return makeCollection(descendantElements(root, false).filter(
      function (element) {
        if (element.localName !== 'label') {
          return false;
        }
        var forId = getAttributeValue(element, 'for');
        if (forId !== null) {
          return !!id && forId === id;
        }
        return element.contains(this);
      }.bind(this)
    ));
  });

  defineAccessor(HTMLElementProto, 'control', function () {
    if (this.localName !== 'label') {
      return undefined;
    }
    var forId = getAttributeValue(this, 'for');
    var doc = ownerDocumentOf(this);
    if (forId && doc) {
      var target = getElementByIdImpl(doc, forId);
      return target && LABELABLE_SET[target.localName] ? target : null;
    }
    var descendants = descendantElements(this, false);
    for (var i = 0; i < descendants.length; i++) {
      if (LABELABLE_SET[descendants[i].localName]) {
        return descendants[i];
      }
    }
    return null;
  });

  defineAccessor(HTMLElementProto, 'files',
    function () {
      return this._files || [];
    },
    function (value) {
      this._files = value || [];
      mutated(this);
    }
  );

  defineAccessor(HTMLElementProto, 'valueAsNumber',
    function () {
      var value = parseFloat(getValueImpl(this));
      return isFinite(value) ? value : NaN;
    },
    function (value) {
      setValueImpl(this, isFinite(Number(value))
        ? formatCssNumber(Number(value))
        : '');
    }
  );

  defineAccessor(HTMLElementProto, 'valueAsDate',
    function () {
      var text = toStringValue(getValueImpl(this));
      if (!text) {
        return null;
      }
      var date = new Date(text);
      return isNaN(date.getTime()) ? null : date;
    },
    function (value) {
      if (!value) {
        setValueImpl(this, '');
        return;
      }
      var date = value instanceof Date ? value : new Date(value);
      setValueImpl(this, isNaN(date.getTime())
        ? ''
        : date.toISOString().slice(0, 10));
    }
  );

  defineAccessor(HTMLElementProto, 'selectionStart',
    function () {
      return this._selectionStart;
    },
    function (value) {
      this._selectionStart = value === null ? null : Number(value);
    }
  );

  defineAccessor(HTMLElementProto, 'selectionEnd',
    function () {
      return this._selectionEnd;
    },
    function (value) {
      this._selectionEnd = value === null ? null : Number(value);
    }
  );

  defineAccessor(HTMLElementProto, 'selectionDirection',
    function () {
      return this._selectionDirection || 'none';
    },
    function (value) {
      this._selectionDirection = toStringValue(value);
    }
  );

  function validityState(element) {
    var state = {
      valueMissing: false,
      typeMismatch: false,
      patternMismatch: false,
      tooLong: false,
      tooShort: false,
      rangeUnderflow: false,
      rangeOverflow: false,
      stepMismatch: false,
      badInput: false,
      customError: !!element._customValidity,
      valid: true
    };
    var tag = element.localName;
    if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
      state.valid = !state.customError;
      return state;
    }
    var value = toStringValue(getValueImpl(element));
    var required = getAttributeValue(element, 'required') !== null;
    var type = tag === 'input' ? inputType(element) : tag;
    if (required) {
      if (type === 'checkbox' || type === 'radio') {
        var group = type === 'radio' ? radioGroup(element) : [element];
        var anyChecked = group.some(function (item) {
          return item.checked;
        });
        state.valueMissing = !anyChecked;
      } else {
        state.valueMissing = value === '';
      }
    }
    if (value !== '') {
      if (type === 'email' &&
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        state.typeMismatch = true;
      }
      if (type === 'url' &&
          !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) {
        state.typeMismatch = true;
      }
      if (type === 'number' || type === 'range') {
        var numeric = parseFloat(value);
        if (!isFinite(numeric)) {
          state.badInput = true;
        } else {
          var minAttr = getAttributeValue(element, 'min');
          var maxAttr = getAttributeValue(element, 'max');
          if (minAttr !== null && numeric < parseFloat(minAttr)) {
            state.rangeUnderflow = true;
          }
          if (maxAttr !== null && numeric > parseFloat(maxAttr)) {
            state.rangeOverflow = true;
          }
          var stepAttr = getAttributeValue(element, 'step');
          if (stepAttr !== null && stepAttr !== 'any') {
            var step = parseFloat(stepAttr);
            var base = minAttr !== null ? parseFloat(minAttr) : 0;
            if (step > 0) {
              var quotient = (numeric - base) / step;
              if (Math.abs(quotient - Math.round(quotient)) > 1e-9) {
                state.stepMismatch = true;
              }
            }
          }
        }
      }
      var pattern = getAttributeValue(element, 'pattern');
      if (pattern !== null) {
        try {
          var regex = new RegExp('^(?:' + pattern + ')$');
          state.patternMismatch = !regex.test(value);
        } catch (err) {
          state.patternMismatch = false;
        }
      }
      var maxLength = parseInt(
        getAttributeValue(element, 'maxlength'), 10
      );
      if (isFinite(maxLength) && value.length > maxLength) {
        state.tooLong = true;
      }
      var minLength = parseInt(
        getAttributeValue(element, 'minlength'), 10
      );
      if (isFinite(minLength) && value.length < minLength) {
        state.tooShort = true;
      }
    }
    state.valid = !state.valueMissing && !state.typeMismatch &&
      !state.patternMismatch && !state.tooLong && !state.tooShort &&
      !state.rangeUnderflow && !state.rangeOverflow &&
      !state.stepMismatch && !state.badInput && !state.customError;
    return state;
  }

  function validationMessageFor(element) {
    if (element._customValidity) {
      return element._customValidity;
    }
    var state = validityState(element);
    if (state.valueMissing) {
      return '請填寫這個欄位。';
    }
    if (state.typeMismatch) {
      return '請輸入正確格式的值。';
    }
    if (state.patternMismatch) {
      return '請依照指定格式輸入。';
    }
    if (state.tooLong) {
      return '輸入內容太長。';
    }
    if (state.tooShort) {
      return '輸入內容太短。';
    }
    if (state.rangeUnderflow) {
      return '值太小。';
    }
    if (state.rangeOverflow) {
      return '值太大。';
    }
    if (state.stepMismatch) {
      return '請輸入符合間隔的值。';
    }
    if (state.badInput) {
      return '請輸入有效的值。';
    }
    return '';
  }

  defineAccessor(HTMLElementProto, 'validity', function () {
    return validityState(this);
  });

  defineAccessor(HTMLElementProto, 'validationMessage', function () {
    return validationMessageFor(this);
  });

  defineAccessor(HTMLElementProto, 'willValidate', function () {
    if (this.localName !== 'input' && this.localName !== 'textarea' &&
        this.localName !== 'select' && this.localName !== 'button') {
      return false;
    }
    if (isDisabledForSelector(this)) {
      return false;
    }
    var type = this.localName === 'input' ? inputType(this) : '';
    return type !== 'hidden' && type !== 'reset' && type !== 'button';
  });

  defineMethod(HTMLElementProto, 'checkValidity', function () {
    if (this.localName === 'form') {
      var controls = formControls(this);
      var allValid = true;
      for (var i = 0; i < controls.length; i++) {
        if (!controls[i].checkValidity()) {
          allValid = false;
        }
      }
      return allValid;
    }
    var valid = validityState(this).valid;
    if (!valid) {
      dispatchEventImpl(this, createEvent('invalid', {
        bubbles: false,
        cancelable: true
      }));
    }
    return valid;
  });

  defineMethod(HTMLElementProto, 'reportValidity', function () {
    var valid = this.checkValidity();
    if (!valid && typeof this.focus === 'function') {
      this.focus();
    }
    return valid;
  });

  defineMethod(HTMLElementProto, 'setCustomValidity', function (message) {
    this._customValidity = toStringValue(message);
    mutated(this);
  });

  defineMethod(HTMLElementProto, 'select', function () {
    var value = toStringValue(getValueImpl(this));
    this._selectionStart = 0;
    this._selectionEnd = value.length;
    dispatchEventImpl(this, createEvent('select', { bubbles: true }));
  });

  defineMethod(HTMLElementProto, 'setSelectionRange', function (
    start, end, direction
  ) {
    this._selectionStart = Number(start) || 0;
    this._selectionEnd = Number(end) || 0;
    this._selectionDirection = direction || 'none';
  });

  defineMethod(HTMLElementProto, 'setRangeText', function (
    replacement, start, end
  ) {
    var value = toStringValue(getValueImpl(this));
    var from = start === undefined
      ? (this._selectionStart || 0)
      : Number(start);
    var to = end === undefined
      ? (this._selectionEnd || from)
      : Number(end);
    var next = value.slice(0, from) + toStringValue(replacement) +
      value.slice(to);
    setValueImpl(this, next);
    this._selectionStart = from;
    this._selectionEnd = from + toStringValue(replacement).length;
  });

  defineMethod(HTMLElementProto, 'stepUp', function (count) {
    stepValue(this, count === undefined ? 1 : Number(count));
  });

  defineMethod(HTMLElementProto, 'stepDown', function (count) {
    stepValue(this, -(count === undefined ? 1 : Number(count)));
  });

  function stepValue(element, steps) {
    var stepAttr = getAttributeValue(element, 'step');
    var step = stepAttr === 'any'
      ? 1
      : parseNumberOr(stepAttr, 1);
    var current = parseNumberOr(getValueImpl(element), 0);
    var next = current + step * steps;
    var minAttr = getAttributeValue(element, 'min');
    var maxAttr = getAttributeValue(element, 'max');
    if (minAttr !== null) {
      next = Math.max(next, parseFloat(minAttr));
    }
    if (maxAttr !== null) {
      next = Math.min(next, parseFloat(maxAttr));
    }
    setValueImpl(element, formatCssNumber(next));
  }

  defineMethod(HTMLElementProto, 'add', function (option, before) {
    if (this.localName !== 'select') {
      return;
    }
    var node = option;
    if (!isElementNode(node)) {
      node = createElementNode('option', ownerDocumentOf(this));
      node.textContent = toStringValue(option);
    }
    if (typeof before === 'number') {
      var options = optionElements(this);
      var reference = options[before] || null;
      insertNode(this, node, reference);
    } else if (isNode(before)) {
      insertNode(this, node, before);
    } else {
      insertNode(this, node, null);
    }
  });

  defineMethod(HTMLElementProto, 'item', function (index) {
    if (this.localName === 'select') {
      var options = optionElements(this);
      return options[Number(index)] || null;
    }
    if (this.localName === 'form') {
      return formControls(this)[Number(index)] || null;
    }
    return null;
  });

  defineMethod(HTMLElementProto, 'namedItem', function (name) {
    if (this.localName !== 'form') {
      return null;
    }
    var controls = formControls(this);
    for (var i = 0; i < controls.length; i++) {
      if (getAttributeValue(controls[i], 'name') === name ||
          getAttributeValue(controls[i], 'id') === name) {
        return controls[i];
      }
    }
    return null;
  });

  function resetForm(form) {
    var controls = formControls(form);
    for (var i = 0; i < controls.length; i++) {
      var control = controls[i];
      if (control.localName === 'select') {
        var options = optionElements(control);
        var anyDefault = options.some(function (option) {
          return getAttributeValue(option, 'selected') !== null;
        });
        for (var o = 0; o < options.length; o++) {
          options[o]._selected = anyDefault
            ? getAttributeValue(options[o], 'selected') !== null
            : o === 0 &&
              getAttributeValue(control, 'multiple') === null;
        }
        control._value = undefined;
      } else if (control.localName === 'textarea') {
        control._value = undefined;
      } else if (control.localName === 'input') {
        control._value = undefined;
        control._checked = undefined;
        control._customValidity = '';
      }
      mutated(control);
    }
    mutated(form);
  }

  defineMethod(HTMLElementProto, 'reset', function () {
    if (this.localName !== 'form') {
      return;
    }
    var event = createEvent('reset', {
      bubbles: true,
      cancelable: true
    });
    if (dispatchEventImpl(this, event)) {
      resetForm(this);
    }
  });

  defineMethod(HTMLElementProto, 'submit', function () {
    if (this.localName !== 'form') {
      return;
    }
    submitForm(this, null, false);
  });

  defineMethod(HTMLElementProto, 'requestSubmit', function (submitter) {
    if (this.localName !== 'form') {
      return;
    }
    submitForm(this, submitter || null, true);
  });

  function submitForm(form, submitter, validate) {
    if (validate &&
        getAttributeValue(form, 'novalidate') === null &&
        !(submitter &&
          getAttributeValue(submitter, 'formnovalidate') !== null)) {
      if (!form.checkValidity()) {
        return false;
      }
    }
    var event = createEvent('submit', {
      bubbles: true,
      cancelable: true,
      submitter: submitter
    });
    var proceed = dispatchEventImpl(form, event);
    if (proceed) {
      var doc = ownerDocumentOf(form);
      var data = collectFormData(form, submitter);
      if (doc) {
        doc._lastSubmit = {
          form: form,
          submitter: submitter,
          data: data,
          action: getAttributeValue(form, 'action') || '',
          method: (getAttributeValue(form, 'method') || 'get')
            .toLowerCase()
        };
        if (typeof doc._onSubmit === 'function') {
          doc._onSubmit(doc._lastSubmit);
        }
      }
    }
    return proceed;
  }

  function collectFormData(form, submitter) {
    var entries = [];
    var controls = formControls(form);
    for (var i = 0; i < controls.length; i++) {
      var control = controls[i];
      var name = getAttributeValue(control, 'name');
      if (!name || isDisabledForSelector(control)) {
        continue;
      }
      if (control.localName === 'button' && control !== submitter) {
        continue;
      }
      if (control.localName === 'input') {
        var type = inputType(control);
        if ((type === 'checkbox' || type === 'radio') &&
            !control.checked) {
          continue;
        }
        if ((type === 'submit' || type === 'button' ||
             type === 'reset' || type === 'image') &&
            control !== submitter) {
          continue;
        }
        if (type === 'file') {
          entries.push([name, '']);
          continue;
        }
      }
      if (control.localName === 'select' &&
          getAttributeValue(control, 'multiple') !== null) {
        var selected = optionElements(control).filter(function (option) {
          return isOptionSelected(option);
        });
        for (var s = 0; s < selected.length; s++) {
          entries.push([name, optionValue(selected[s])]);
        }
        continue;
      }
      entries.push([name, toStringValue(getValueImpl(control))]);
    }
    return entries;
  }

  /* ================================================================
   * 十一、焦點、點擊、幾何
   * ================================================================ */

  defineMethod(HTMLElementProto, 'focus', function (options) {
    var doc = ownerDocumentOf(this);
    if (!doc) {
      return;
    }
    if (isDisabledForSelector(this)) {
      return;
    }
    var previous = doc.activeElement;
    if (previous === this) {
      return;
    }
    if (previous && isElementNode(previous)) {
      dispatchEventImpl(previous, createEvent('blur', {
        bubbles: false,
        relatedTarget: this
      }));
      dispatchEventImpl(previous, createEvent('focusout', {
        bubbles: true,
        relatedTarget: this
      }));
    }
    doc.activeElement = this;
    dispatchEventImpl(this, createEvent('focus', {
      bubbles: false,
      relatedTarget: previous || null
    }));
    dispatchEventImpl(this, createEvent('focusin', {
      bubbles: true,
      relatedTarget: previous || null
    }));
    mutated(this);
  });

  defineMethod(HTMLElementProto, 'blur', function () {
    var doc = ownerDocumentOf(this);
    if (!doc || doc.activeElement !== this) {
      return;
    }
    doc.activeElement = doc.body || null;
    dispatchEventImpl(this, createEvent('blur', { bubbles: false }));
    dispatchEventImpl(this, createEvent('focusout', { bubbles: true }));
    mutated(this);
  });

  defineMethod(HTMLElementProto, 'click', function () {
    if (isDisabledForSelector(this) &&
        FORM_CONTROL_SET[this.localName]) {
      return;
    }
    var tag = this.localName;
    var type = tag === 'input' ? inputType(this) : '';
    var previousChecked = this.checked;
    var toggled = false;
    if (tag === 'input' && type === 'checkbox') {
      setCheckedImpl(this, !previousChecked);
      this._indeterminate = false;
      toggled = true;
    } else if (tag === 'input' && type === 'radio' &&
               !previousChecked) {
      setCheckedImpl(this, true);
      toggled = true;
    }
    var event = createEvent('click', {
      bubbles: true,
      cancelable: true
    });
    var proceed = dispatchEventImpl(this, event);
    if (!proceed) {
      if (toggled && type === 'checkbox') {
        setCheckedImpl(this, previousChecked);
      } else if (toggled && type === 'radio') {
        this._checked = previousChecked;
        mutated(this);
      }
      return;
    }
    if (toggled) {
      dispatchEventImpl(this, createEvent('input', { bubbles: true }));
      dispatchEventImpl(this, createEvent('change', { bubbles: true }));
    }
    if (tag === 'label') {
      var control = this.control;
      if (control && control !== this &&
          typeof control.click === 'function') {
        control.click();
      }
      return;
    }
    if (tag === 'summary') {
      var details = this.parentElement;
      if (details && details.localName === 'details') {
        var wasOpen = getAttributeValue(details, 'open') !== null;
        if (wasOpen) {
          removeAttributeImpl(details, 'open', false);
        } else {
          setAttributeImpl(details, 'open', '', false);
        }
        dispatchEventImpl(details, createEvent('toggle', {
          bubbles: false
        }));
      }
      return;
    }
    var isSubmit = (tag === 'button' &&
      (getAttributeValue(this, 'type') || 'submit').toLowerCase() ===
        'submit') ||
      (tag === 'input' && (type === 'submit' || type === 'image'));
    var isReset = (tag === 'button' || tag === 'input') &&
      (getAttributeValue(this, 'type') || '').toLowerCase() === 'reset';
    if (isSubmit) {
      var form = formOwner(this);
      if (form) {
        submitForm(form, this, true);
      }
      return;
    }
    if (isReset) {
      var resetOwner = formOwner(this);
      if (resetOwner) {
        resetOwner.reset();
      }
      return;
    }
    if (tag === 'a' || tag === 'area') {
      var href = getAttributeValue(this, 'href');
      var doc = ownerDocumentOf(this);
      if (href !== null && doc &&
          typeof doc._onNavigate === 'function') {
        doc._onNavigate(href, this);
      }
    }
  });

  function boxNumber(box, names, fallback) {
    if (!box) {
      return fallback || 0;
    }
    for (var i = 0; i < names.length; i++) {
      if (box[names[i]] !== undefined && box[names[i]] !== null) {
        var value = Number(box[names[i]]);
        return isFinite(value) ? value : (fallback || 0);
      }
    }
    return fallback || 0;
  }

  function rectFromBox(element) {
    var box = element._box;
    var x = boxNumber(box, ['x', 'left', 'offsetLeft'], 0);
    var y = boxNumber(box, ['y', 'top', 'offsetTop'], 0);
    var width = boxNumber(box, ['width', 'offsetWidth'], 0);
    var height = boxNumber(box, ['height', 'offsetHeight'], 0);
    return {
      x: x,
      y: y,
      width: width,
      height: height,
      top: y,
      left: x,
      right: x + width,
      bottom: y + height,
      toJSON: function () {
        return {
          x: x,
          y: y,
          width: width,
          height: height,
          top: y,
          left: x,
          right: x + width,
          bottom: y + height
        };
      }
    };
  }

  defineMethod(ElementProto, 'getBoundingClientRect', function () {
    return rectFromBox(this);
  });

  defineMethod(ElementProto, 'getClientRects', function () {
    var rect = rectFromBox(this);
    var list = rect.width === 0 && rect.height === 0 ? [] : [rect];
    list.item = function (index) {
      return list[Number(index)] || null;
    };
    return list;
  });

  defineAccessor(ElementProto, 'offsetWidth', function () {
    return boxNumber(this._box, ['offsetWidth', 'width'], 0);
  });

  defineAccessor(ElementProto, 'offsetHeight', function () {
    return boxNumber(this._box, ['offsetHeight', 'height'], 0);
  });

  defineAccessor(ElementProto, 'offsetLeft', function () {
    return boxNumber(this._box, ['offsetLeft', 'x', 'left'], 0);
  });

  defineAccessor(ElementProto, 'offsetTop', function () {
    return boxNumber(this._box, ['offsetTop', 'y', 'top'], 0);
  });

  defineAccessor(ElementProto, 'offsetParent', function () {
    if (this._box && this._box.offsetParent) {
      return this._box.offsetParent;
    }
    if (this.localName === 'body' || this.localName === 'html') {
      return null;
    }
    var current = this.parentElement;
    while (current) {
      var position = '';
      if (current._computed && current._computed.position) {
        position = toStringValue(current._computed.position);
      } else {
        position = getDeclValue(current._styleDecls, 'position');
      }
      if (position && position !== 'static') {
        return current;
      }
      if (current.localName === 'body') {
        return current;
      }
      current = current.parentElement;
    }
    return null;
  });

  defineAccessor(ElementProto, 'clientWidth', function () {
    return boxNumber(
      this._box, ['clientWidth', 'width', 'offsetWidth'], 0
    );
  });

  defineAccessor(ElementProto, 'clientHeight', function () {
    return boxNumber(
      this._box, ['clientHeight', 'height', 'offsetHeight'], 0
    );
  });

  defineAccessor(ElementProto, 'clientLeft', function () {
    return boxNumber(this._box, ['clientLeft', 'borderLeftWidth'], 0);
  });

  defineAccessor(ElementProto, 'clientTop', function () {
    return boxNumber(this._box, ['clientTop', 'borderTopWidth'], 0);
  });

  defineAccessor(ElementProto, 'scrollWidth', function () {
    var width = boxNumber(this._box, ['scrollWidth'], 0);
    return Math.max(width, this.clientWidth);
  });

  defineAccessor(ElementProto, 'scrollHeight', function () {
    var height = boxNumber(this._box, ['scrollHeight'], 0);
    return Math.max(height, this.clientHeight);
  });

  defineAccessor(ElementProto, 'scrollTop',
    function () {
      return this._scrollTop || 0;
    },
    function (value) {
      this._scrollTop = Math.max(0, Number(value) || 0);
    }
  );

  defineAccessor(ElementProto, 'scrollLeft',
    function () {
      return this._scrollLeft || 0;
    },
    function (value) {
      this._scrollLeft = Math.max(0, Number(value) || 0);
    }
  );

  defineMethod(ElementProto, 'scrollTo', function (x, y) {
    if (x && typeof x === 'object') {
      this._scrollLeft = Math.max(0, Number(x.left) || 0);
      this._scrollTop = Math.max(0, Number(x.top) || 0);
    } else {
      this._scrollLeft = Math.max(0, Number(x) || 0);
      this._scrollTop = Math.max(0, Number(y) || 0);
    }
    dispatchEventImpl(this, createEvent('scroll', { bubbles: false }));
  });

  defineMethod(ElementProto, 'scrollBy', function (x, y) {
    var dx = x && typeof x === 'object' ? Number(x.left) || 0 : Number(x) || 0;
    var dy = x && typeof x === 'object' ? Number(x.top) || 0 : Number(y) || 0;
    this.scrollTo(this._scrollLeft + dx, this._scrollTop + dy);
  });

  defineMethod(ElementProto, 'scroll', function (x, y) {
    this.scrollTo(x, y);
  });

  defineMethod(ElementProto, 'scrollIntoView', function () {
    var doc = ownerDocumentOf(this);
    if (doc) {
      doc._lastScrollIntoView = this;
      mutated(this);
    }
  });

  defineMethod(ElementProto, 'setPointerCapture', function (pointerId) {
    this._pointerCapture = pointerId;
  });

  defineMethod(ElementProto, 'releasePointerCapture', function () {
    this._pointerCapture = null;
  });

  defineMethod(ElementProto, 'hasPointerCapture', function (pointerId) {
    return this._pointerCapture === pointerId;
  });

  defineMethod(ElementProto, 'requestFullscreen', function () {
    var doc = ownerDocumentOf(this);
    if (doc) {
      doc.fullscreenElement = this;
    }
    return typeof Promise !== 'undefined'
      ? Promise.resolve()
      : undefined;
  });

  defineMethod(ElementProto, 'requestPointerLock', function () {
    var doc = ownerDocumentOf(this);
    if (doc) {
      doc.pointerLockElement = this;
    }
  });

  defineMethod(ElementProto, 'animate', function (keyframes, options) {
    var animation = {
      id: '',
      playState: 'running',
      currentTime: 0,
      startTime: nowTimestamp(),
      playbackRate: 1,
      effect: {
        target: this,
        getKeyframes: function () {
          return Array.isArray(keyframes) ? keyframes.slice() : [];
        },
        getTiming: function () {
          return typeof options === 'object' && options
            ? options
            : { duration: Number(options) || 0 };
        }
      },
      cancel: function () {
        animation.playState = 'idle';
      },
      finish: function () {
        animation.playState = 'finished';
        if (typeof animation.onfinish === 'function') {
          animation.onfinish(createEvent('finish'));
        }
      },
      pause: function () {
        animation.playState = 'paused';
      },
      play: function () {
        animation.playState = 'running';
      },
      reverse: function () {
        animation.playbackRate = -animation.playbackRate;
      },
      onfinish: null,
      oncancel: null
    };
    if (!this._animations) {
      this._animations = [];
    }
    this._animations.push(animation);
    return animation;
  });

  defineMethod(ElementProto, 'getAnimations', function () {
    return this._animations ? this._animations.slice() : [];
  });

  defineMethod(ElementProto, 'computedStyleMap', function () {
    var element = this;
    return {
      get: function (property) {
        var value = computedStyleValue(element, property);
        return value === '' ? null : { toString: function () {
          return value;
        } };
      },
      has: function (property) {
        return computedStyleValue(element, property) !== '';
      }
    };
  });

  /* ================================================================
   * 十二、Document
   * ================================================================ */

  function findChildElement(node, tag) {
    if (!node) {
      return null;
    }
    for (var i = 0; i < node.childNodes.length; i++) {
      var child = node.childNodes[i];
      if (isElementNode(child) && child.localName === tag) {
        return child;
      }
    }
    return null;
  }

  function ensureDocumentStructure(doc) {
    var html = findChildElement(doc, 'html');
    if (!html) {
      html = doc.childNodes.filter(isElementNode)[0] || null;
    }
    if (!html) {
      html = createElementNode('html', doc);
      html.parentNode = doc;
      doc.childNodes.push(html);
    }
    var head = findChildElement(html, 'head');
    if (!head) {
      head = createElementNode('head', doc);
      head.parentNode = html;
      html.childNodes.unshift(head);
    }
    var body = findChildElement(html, 'body');
    if (!body) {
      body = createElementNode('body', doc);
      body.parentNode = html;
      html.childNodes.push(body);
    }
    return { html: html, head: head, body: body };
  }

  function createDocumentImpl() {
    var doc = makeNode(
      NODE_TYPE.DOCUMENT_NODE,
      '#document',
      null,
      DocumentProto
    );
    doc.ownerDocument = null;
    doc._dirty = false;
    doc._onMutate = null;
    doc._mutationCount = 0;
    doc._cookieJar = {};
    doc._cookieOrder = [];
    doc.location = { href: 'about:blank' };
    doc.readyState = 'complete';
    doc.compatMode = 'CSS1Compat';
    doc.characterSet = 'UTF-8';
    doc.charset = 'UTF-8';
    doc.inputEncoding = 'UTF-8';
    doc.contentType = 'text/html';
    doc.doctype = null;
    doc.defaultView = null;
    doc.referrer = '';
    doc.domain = '';
    doc.lastModified = '';
    doc.visibilityState = 'visible';
    doc.hidden = false;
    doc.fullscreenElement = null;
    doc.pointerLockElement = null;
    doc.currentScript = null;
    doc._selection = null;
    doc._lastSubmit = null;
    doc._onSubmit = null;
    doc._onNavigate = null;
    var structure = ensureDocumentStructure(doc);
    doc.activeElement = structure.body;
    doc._dirty = false;
    return doc;
  }

  function getElementByIdImpl(root, id) {
    var wanted = toStringValue(id);
    if (!wanted) {
      return null;
    }
    var elements = descendantElements(root, true);
    for (var i = 0; i < elements.length; i++) {
      if (getAttributeValue(elements[i], 'id') === wanted) {
        return elements[i];
      }
    }
    return null;
  }

  defineMethod(DocumentProto, '_ensureStructure', function () {
    var structure = ensureDocumentStructure(this);
    if (!this.activeElement) {
      this.activeElement = structure.body;
    }
    return structure;
  });

  defineAccessor(DocumentProto, 'documentElement', function () {
    return ensureDocumentStructure(this).html;
  });

  defineAccessor(DocumentProto, 'head', function () {
    return ensureDocumentStructure(this).head;
  });

  defineAccessor(DocumentProto, 'body',
    function () {
      return ensureDocumentStructure(this).body;
    },
    function (newBody) {
      if (!isElementNode(newBody)) {
        throw new TypeError('document.body 必須是元素節點');
      }
      var structure = ensureDocumentStructure(this);
      var oldBody = structure.body;
      if (oldBody === newBody) {
        return;
      }
      var parent = oldBody.parentNode || structure.html;
      var index = parent.childNodes.indexOf(oldBody);
      if (newBody.parentNode) {
        detachFromParent(newBody);
      }
      oldBody.parentNode = null;
      newBody.parentNode = parent;
      adoptSubtree(newBody, this);
      if (index === -1) {
        parent.childNodes.push(newBody);
      } else {
        parent.childNodes.splice(index, 1, newBody);
      }
      this.activeElement = newBody;
      mutated(this, {
        type: 'childList',
        addedNodes: [newBody],
        removedNodes: [oldBody]
      });
    }
  );

  defineAccessor(DocumentProto, 'title',
    function () {
      var head = ensureDocumentStructure(this).head;
      var title = findChildElement(head, 'title');
      return title ? textOfNode(title) : '';
    },
    function (value) {
      var head = ensureDocumentStructure(this).head;
      var title = findChildElement(head, 'title');
      if (!title) {
        title = createElementNode('title', this);
        insertNode(head, title, null);
      }
      title.textContent = toStringValue(value);
    }
  );

  defineAccessor(DocumentProto, 'cookie',
    function () {
      var now = typeof Date !== 'undefined' ? Date.now() : 0;
      var parts = [];
      for (var i = 0; i < this._cookieOrder.length; i++) {
        var name = this._cookieOrder[i];
        var entry = this._cookieJar[name];
        if (!entry) {
          continue;
        }
        if (entry.expires !== null && entry.expires <= now) {
          delete this._cookieJar[name];
          continue;
        }
        parts.push(name + '=' + entry.value);
      }
      return parts.join('; ');
    },
    function (value) {
      var segments = toStringValue(value).split(';');
      var first = trimString(segments[0] || '');
      var equals = first.indexOf('=');
      if (equals === -1) {
        return;
      }
      var name = trimString(first.slice(0, equals));
      var cookieValue = trimString(first.slice(equals + 1));
      if (!name) {
        return;
      }
      var expires = null;
      var maxAge = null;
      for (var i = 1; i < segments.length; i++) {
        var pair = trimString(segments[i]);
        var pairEquals = pair.indexOf('=');
        var key = (pairEquals === -1
          ? pair
          : pair.slice(0, pairEquals)).toLowerCase();
        var val = pairEquals === -1 ? '' : pair.slice(pairEquals + 1);
        if (key === 'expires') {
          var parsed = Date.parse(val);
          if (isFinite(parsed)) {
            expires = parsed;
          }
        } else if (key === 'max-age') {
          maxAge = parseInt(val, 10);
        }
      }
      var now = typeof Date !== 'undefined' ? Date.now() : 0;
      if (maxAge !== null && isFinite(maxAge)) {
        expires = now + maxAge * 1000;
      }
      if (expires !== null && expires <= now) {
        delete this._cookieJar[name];
        var orderIndex = this._cookieOrder.indexOf(name);
        if (orderIndex !== -1) {
          this._cookieOrder.splice(orderIndex, 1);
        }
        return;
      }
      if (!hasOwn(this._cookieJar, name)) {
        this._cookieOrder.push(name);
      }
      this._cookieJar[name] = { value: cookieValue, expires: expires };
    }
  );

  defineAccessor(DocumentProto, 'URL', function () {
    return this.location && this.location.href
      ? this.location.href
      : 'about:blank';
  });

  defineAccessor(DocumentProto, 'documentURI', function () {
    return this.URL;
  });

  defineAccessor(DocumentProto, 'baseURI', function () {
    return this.URL;
  });

  defineMethod(DocumentProto, 'createElement', function (tag, options) {
    return createElementNode(tag, this, options);
  });

  defineMethod(DocumentProto, 'createElementNS', function (
    namespace, tag, options
  ) {
    var element = createElementNode(tag, this, options);
    element.namespaceURI = toStringValue(namespace);
    return element;
  });

  defineMethod(DocumentProto, 'createTextNode', function (text) {
    return createTextNodeImpl(text, this);
  });

  defineMethod(DocumentProto, 'createComment', function (text) {
    return createCommentImpl(text, this);
  });

  defineMethod(DocumentProto, 'createDocumentFragment', function () {
    return createFragmentImpl(this);
  });

  defineMethod(DocumentProto, 'createAttribute', function (name) {
    var key = validateAttributeName(name);
    return makeAttributeNode(key, '', null);
  });

  defineMethod(DocumentProto, 'createEvent', function (type) {
    return createEvent(type);
  });

  defineMethod(DocumentProto, 'getElementById', function (id) {
    return getElementByIdImpl(this, id);
  });

  defineMethod(DocumentProto, 'getElementsByName', function (name) {
    return getElementsByNameImpl(this, name);
  });

  defineMethod(DocumentProto, 'hasFocus', function () {
    return !!this.activeElement &&
      this.activeElement !== this.body;
  });

  defineMethod(DocumentProto, 'importNode', function (node, deep) {
    if (!isNode(node)) {
      throw new TypeError('importNode 需要節點參數');
    }
    var copy = cloneNodeImpl(node, !!deep);
    adoptSubtree(copy, this);
    return copy;
  });

  defineMethod(DocumentProto, 'adoptNode', function (node) {
    if (!isNode(node)) {
      throw new TypeError('adoptNode 需要節點參數');
    }
    if (node.parentNode) {
      detachFromParent(node);
    }
    adoptSubtree(node, this);
    return node;
  });

  defineMethod(DocumentProto, 'createRange', function () {
    return createRangeImpl(this);
  });

  defineMethod(DocumentProto, 'createTreeWalker', function (
    root, whatToShow, filter
  ) {
    return createTreeWalkerImpl(root, whatToShow, filter, false);
  });

  defineMethod(DocumentProto, 'createNodeIterator', function (
    root, whatToShow, filter
  ) {
    return createTreeWalkerImpl(root, whatToShow, filter, true);
  });

  defineMethod(DocumentProto, 'getSelection', function () {
    if (!this._selection) {
      this._selection = createSelectionImpl(this);
    }
    return this._selection;
  });

  defineMethod(DocumentProto, 'execCommand', function () {
    return false;
  });

  defineMethod(DocumentProto, 'queryCommandSupported', function () {
    return false;
  });

  defineMethod(DocumentProto, 'exitFullscreen', function () {
    this.fullscreenElement = null;
    return typeof Promise !== 'undefined'
      ? Promise.resolve()
      : undefined;
  });

  defineMethod(DocumentProto, 'exitPointerLock', function () {
    this.pointerLockElement = null;
  });

  defineMethod(DocumentProto, 'write', function () {
    var html = Array.prototype.join.call(arguments, '');
    var body = ensureDocumentStructure(this).body;
    var nodes = parseHtmlToNodes(html, body);
    for (var i = 0; i < nodes.length; i++) {
      insertNode(body, nodes[i], null);
    }
  });

  defineMethod(DocumentProto, 'writeln', function () {
    var html = Array.prototype.join.call(arguments, '') + '\n';
    this.write(html);
  });

  defineMethod(DocumentProto, 'open', function () {
    var structure = ensureDocumentStructure(this);
    structure.body.replaceChildren();
    this.readyState = 'loading';
    return this;
  });

  defineMethod(DocumentProto, 'close', function () {
    this.readyState = 'complete';
  });

  function defineDocumentCollection(name, predicate) {
    defineAccessor(DocumentProto, name, function () {
      return makeCollection(
        descendantElements(this, false).filter(predicate)
      );
    });
  }

  defineDocumentCollection('forms', function (element) {
    return element.localName === 'form';
  });
  defineDocumentCollection('images', function (element) {
    return element.localName === 'img';
  });
  defineDocumentCollection('links', function (element) {
    return (element.localName === 'a' ||
      element.localName === 'area') &&
      getAttributeValue(element, 'href') !== null;
  });
  defineDocumentCollection('scripts', function (element) {
    return element.localName === 'script';
  });
  defineDocumentCollection('anchors', function (element) {
    return element.localName === 'a' &&
      getAttributeValue(element, 'name') !== null;
  });
  defineDocumentCollection('embeds', function (element) {
    return element.localName === 'embed';
  });
  defineDocumentCollection('plugins', function (element) {
    return element.localName === 'embed';
  });
  defineDocumentCollection('applets', function (element) {
    return element.localName === 'applet';
  });
  defineDocumentCollection('all', function () {
    return true;
  });

  defineAccessor(DocumentProto, 'styleSheets', function () {
    var sheets = descendantElements(this, false).filter(
      function (element) {
        return element.localName === 'style' ||
          (element.localName === 'link' &&
           splitTokens(getAttributeValue(element, 'rel'))
             .indexOf('stylesheet') !== -1);
      }
    ).map(function (element) {
      return {
        ownerNode: element,
        href: getAttributeValue(element, 'href'),
        title: getAttributeValue(element, 'title') || '',
        media: {
          mediaText: getAttributeValue(element, 'media') || ''
        },
        disabled: false,
        cssRules: [],
        insertRule: function () {
          return 0;
        },
        deleteRule: function () {}
      };
    });
    sheets.item = function (index) {
      return sheets[Number(index)] || null;
    };
    return sheets;
  });

  defineAccessor(DocumentProto, 'fonts', function () {
    if (!this._fonts) {
      this._fonts = {
        status: 'loaded',
        check: function () {
          return true;
        },
        load: function () {
          return typeof Promise !== 'undefined'
            ? Promise.resolve([])
            : [];
        },
        add: function () {},
        delete: function () {
          return false;
        },
        clear: function () {},
        forEach: function () {}
      };
    }
    return this._fonts;
  });

  /* ================================================================
   * 十三、MutationObserver、Range、TreeWalker、Selection
   * ================================================================ */

  var mutationObservers = [];
  var mutationFlushScheduled = false;

  function notifyMutationObservers(record) {
    var queued = false;
    for (var i = 0; i < mutationObservers.length; i++) {
      var observer = mutationObservers[i];
      for (var t = 0; t < observer._targets.length; t++) {
        var entry = observer._targets[t];
        if (mutationRecordMatches(record, entry)) {
          observer._records.push(record);
          queued = true;
          break;
        }
      }
    }
    if (queued && !mutationFlushScheduled) {
      mutationFlushScheduled = true;
      if (typeof Promise !== 'undefined' && Promise.resolve) {
        Promise.resolve().then(function () {
          flushMutationObservers();
        });
      }
    }
  }

  function mutationRecordMatches(record, entry) {
    var options = entry.options;
    var target = entry.target;
    var inScope = record.target === target ||
      (options.subtree && isNode(target) &&
       target.contains(record.target));
    if (!inScope) {
      return false;
    }
    if (record.type === 'childList') {
      return !!options.childList;
    }
    if (record.type === 'attributes') {
      if (!options.attributes) {
        return false;
      }
      if (options.attributeFilter &&
          options.attributeFilter.indexOf(record.attributeName) === -1) {
        return false;
      }
      return true;
    }
    if (record.type === 'characterData') {
      return !!options.characterData;
    }
    return false;
  }

  function flushMutationObservers() {
    mutationFlushScheduled = false;
    var observers = mutationObservers.slice();
    for (var i = 0; i < observers.length; i++) {
      var observer = observers[i];
      if (observer._records.length === 0) {
        continue;
      }
      var records = observer._records;
      observer._records = [];
      try {
        observer._callback(records, observer);
      } catch (err) {
        if (typeof console !== 'undefined' && console.error) {
          console.error('MutationObserver 回呼錯誤：', err);
        }
      }
    }
  }

  function MutationObserver(callback) {
    if (!(this instanceof MutationObserver)) {
      return new MutationObserver(callback);
    }
    if (typeof callback !== 'function') {
      throw new TypeError('MutationObserver 需要回呼函式');
    }
    this._callback = callback;
    this._targets = [];
    this._records = [];
    mutationObservers.push(this);
  }

  MutationObserver.prototype.observe = function (target, options) {
    if (!isNode(target)) {
      throw new TypeError('observe 需要節點參數');
    }
    var opts = options || {};
    var normalized = {
      childList: !!opts.childList,
      attributes: !!opts.attributes ||
        opts.attributeFilter !== undefined ||
        !!opts.attributeOldValue,
      characterData: !!opts.characterData ||
        !!opts.characterDataOldValue,
      subtree: !!opts.subtree,
      attributeOldValue: !!opts.attributeOldValue,
      characterDataOldValue: !!opts.characterDataOldValue,
      attributeFilter: opts.attributeFilter
        ? opts.attributeFilter.map(function (name) {
            return toStringValue(name).toLowerCase();
          })
        : null
    };
    if (!normalized.childList && !normalized.attributes &&
        !normalized.characterData) {
      throw new TypeError(
        'observe 至少需要 childList、attributes 或 characterData 之一'
      );
    }
    for (var i = 0; i < this._targets.length; i++) {
      if (this._targets[i].target === target) {
        this._targets[i].options = normalized;
        return;
      }
    }
    this._targets.push({ target: target, options: normalized });
  };

  MutationObserver.prototype.disconnect = function () {
    this._targets = [];
    this._records = [];
  };

  MutationObserver.prototype.takeRecords = function () {
    var records = this._records;
    this._records = [];
    return records;
  };

  var NODE_FILTER = {
    FILTER_ACCEPT: 1,
    FILTER_REJECT: 2,
    FILTER_SKIP: 3,
    SHOW_ALL: 0xFFFFFFFF,
    SHOW_ELEMENT: 0x1,
    SHOW_ATTRIBUTE: 0x2,
    SHOW_TEXT: 0x4,
    SHOW_CDATA_SECTION: 0x8,
    SHOW_ENTITY_REFERENCE: 0x10,
    SHOW_ENTITY: 0x20,
    SHOW_PROCESSING_INSTRUCTION: 0x40,
    SHOW_COMMENT: 0x80,
    SHOW_DOCUMENT: 0x100,
    SHOW_DOCUMENT_TYPE: 0x200,
    SHOW_DOCUMENT_FRAGMENT: 0x400,
    SHOW_NOTATION: 0x800
  };

  function nodeFilterAccepts(node, whatToShow, filter) {
    var mask = whatToShow === undefined || whatToShow === null
      ? NODE_FILTER.SHOW_ALL
      : whatToShow;
    var bit = 1 << (node.nodeType - 1);
    if ((mask & bit) === 0) {
      return NODE_FILTER.FILTER_SKIP;
    }
    if (!filter) {
      return NODE_FILTER.FILTER_ACCEPT;
    }
    var result;
    if (typeof filter === 'function') {
      result = filter(node);
    } else if (typeof filter.acceptNode === 'function') {
      result = filter.acceptNode(node);
    } else {
      return NODE_FILTER.FILTER_ACCEPT;
    }
    if (result === NODE_FILTER.FILTER_REJECT) {
      return NODE_FILTER.FILTER_REJECT;
    }
    if (result === NODE_FILTER.FILTER_SKIP || result === false) {
      return NODE_FILTER.FILTER_SKIP;
    }
    return NODE_FILTER.FILTER_ACCEPT;
  }

  function collectFilteredNodes(root, whatToShow, filter, includeRoot) {
    var out = [];
    function visit(node, isRoot) {
      var verdict = nodeFilterAccepts(node, whatToShow, filter);
      if (verdict === NODE_FILTER.FILTER_REJECT && !isRoot) {
        return;
      }
      if ((includeRoot || !isRoot) &&
          verdict === NODE_FILTER.FILTER_ACCEPT) {
        out.push(node);
      }
      var children = node.childNodes || [];
      for (var i = 0; i < children.length; i++) {
        visit(children[i], false);
      }
    }
    visit(root, true);
    return out;
  }

  function createTreeWalkerImpl(root, whatToShow, filter, isIterator) {
    if (!isNode(root)) {
      throw new TypeError('TreeWalker 需要根節點');
    }
    var walker = {
      root: root,
      whatToShow: whatToShow === undefined
        ? NODE_FILTER.SHOW_ALL
        : whatToShow,
      filter: filter || null,
      currentNode: root,
      _index: -1,
      nextNode: function () {
        var nodes = collectFilteredNodes(
          root, walker.whatToShow, walker.filter, isIterator
        );
        var currentIndex = nodes.indexOf(walker.currentNode);
        var nextIndex = currentIndex === -1
          ? walker._index + 1
          : currentIndex + 1;
        if (nextIndex >= nodes.length) {
          return null;
        }
        walker._index = nextIndex;
        walker.currentNode = nodes[nextIndex];
        return walker.currentNode;
      },
      previousNode: function () {
        var nodes = collectFilteredNodes(
          root, walker.whatToShow, walker.filter, isIterator
        );
        var currentIndex = nodes.indexOf(walker.currentNode);
        var previousIndex = currentIndex === -1
          ? walker._index - 1
          : currentIndex - 1;
        if (previousIndex < 0) {
          return null;
        }
        walker._index = previousIndex;
        walker.currentNode = nodes[previousIndex];
        return walker.currentNode;
      },
      parentNode: function () {
        var current = walker.currentNode.parentNode;
        while (current && current !== root.parentNode) {
          if (nodeFilterAccepts(
            current, walker.whatToShow, walker.filter
          ) === NODE_FILTER.FILTER_ACCEPT) {
            walker.currentNode = current;
            return current;
          }
          if (current === root) {
            break;
          }
          current = current.parentNode;
        }
        return null;
      },
      firstChild: function () {
        return walker._childAt(false);
      },
      lastChild: function () {
        return walker._childAt(true);
      },
      _childAt: function (last) {
        var children = walker.currentNode.childNodes || [];
        var ordered = last ? children.slice().reverse() : children;
        for (var i = 0; i < ordered.length; i++) {
          var candidates = collectFilteredNodes(
            ordered[i], walker.whatToShow, walker.filter, true
          );
          if (candidates.length > 0) {
            walker.currentNode = last
              ? candidates[candidates.length - 1]
              : candidates[0];
            return walker.currentNode;
          }
        }
        return null;
      },
      nextSibling: function () {
        return walker._siblingAt(1);
      },
      previousSibling: function () {
        return walker._siblingAt(-1);
      },
      _siblingAt: function (direction) {
        var current = walker.currentNode;
        var sibling = direction > 0
          ? current.nextSibling
          : current.previousSibling;
        while (sibling) {
          var candidates = collectFilteredNodes(
            sibling, walker.whatToShow, walker.filter, true
          );
          if (candidates.length > 0) {
            walker.currentNode = direction > 0
              ? candidates[0]
              : candidates[candidates.length - 1];
            return walker.currentNode;
          }
          sibling = direction > 0
            ? sibling.nextSibling
            : sibling.previousSibling;
        }
        return null;
      },
      detach: function () {}
    };
    if (isIterator) {
      walker.referenceNode = root;
      walker.pointerBeforeReferenceNode = true;
    }
    return walker;
  }

  function rangeBoundaryOrder(aNode, aOffset, bNode, bOffset) {
    if (aNode === bNode) {
      if (aOffset < bOffset) {
        return -1;
      }
      if (aOffset > bOffset) {
        return 1;
      }
      return 0;
    }
    var position = aNode.compareDocumentPosition(bNode);
    if (position & DOCUMENT_POSITION.CONTAINED_BY) {
      var child = bNode;
      while (child.parentNode !== aNode) {
        child = child.parentNode;
      }
      var index = aNode.childNodes.indexOf(child);
      return aOffset <= index ? -1 : 1;
    }
    if (position & DOCUMENT_POSITION.CONTAINS) {
      var ancestorChild = aNode;
      while (ancestorChild.parentNode !== bNode) {
        ancestorChild = ancestorChild.parentNode;
      }
      var ancestorIndex = bNode.childNodes.indexOf(ancestorChild);
      return bOffset <= ancestorIndex ? 1 : -1;
    }
    if (position & DOCUMENT_POSITION.FOLLOWING) {
      return -1;
    }
    return 1;
  }

  function createRangeImpl(doc) {
    var range = {
      startContainer: doc,
      startOffset: 0,
      endContainer: doc,
      endOffset: 0,
      setStart: function (node, offset) {
        range.startContainer = node;
        range.startOffset = Number(offset) || 0;
        if (rangeBoundaryOrder(
          range.startContainer, range.startOffset,
          range.endContainer, range.endOffset
        ) > 0) {
          range.endContainer = node;
          range.endOffset = range.startOffset;
        }
      },
      setEnd: function (node, offset) {
        range.endContainer = node;
        range.endOffset = Number(offset) || 0;
        if (rangeBoundaryOrder(
          range.startContainer, range.startOffset,
          range.endContainer, range.endOffset
        ) > 0) {
          range.startContainer = node;
          range.startOffset = range.endOffset;
        }
      },
      setStartBefore: function (node) {
        range.setStart(
          node.parentNode,
          node.parentNode.childNodes.indexOf(node)
        );
      },
      setStartAfter: function (node) {
        range.setStart(
          node.parentNode,
          node.parentNode.childNodes.indexOf(node) + 1
        );
      },
      setEndBefore: function (node) {
        range.setEnd(
          node.parentNode,
          node.parentNode.childNodes.indexOf(node)
        );
      },
      setEndAfter: function (node) {
        range.setEnd(
          node.parentNode,
          node.parentNode.childNodes.indexOf(node) + 1
        );
      },
      collapse: function (toStart) {
        if (toStart) {
          range.endContainer = range.startContainer;
          range.endOffset = range.startOffset;
        } else {
          range.startContainer = range.endContainer;
          range.startOffset = range.endOffset;
        }
      },
      selectNode: function (node) {
        range.setStartBefore(node);
        range.setEndAfter(node);
      },
      selectNodeContents: function (node) {
        range.startContainer = node;
        range.startOffset = 0;
        range.endContainer = node;
        range.endOffset = node.nodeType === NODE_TYPE.TEXT_NODE ||
          node.nodeType === NODE_TYPE.COMMENT_NODE
          ? toStringValue(node.data).length
          : node.childNodes.length;
      },
      cloneRange: function () {
        var copy = createRangeImpl(doc);
        copy.startContainer = range.startContainer;
        copy.startOffset = range.startOffset;
        copy.endContainer = range.endContainer;
        copy.endOffset = range.endOffset;
        return copy;
      },
      cloneContents: function () {
        var fragment = createFragmentImpl(doc);
        var nodes = rangeContentsNodes(range, false);
        for (var i = 0; i < nodes.length; i++) {
          var copy = cloneNodeImpl(nodes[i], true);
          copy.parentNode = fragment;
          fragment.childNodes.push(copy);
        }
        return fragment;
      },
      extractContents: function () {
        var fragment = createFragmentImpl(doc);
        var nodes = rangeContentsNodes(range, true);
        for (var i = 0; i < nodes.length; i++) {
          nodes[i].parentNode = fragment;
          fragment.childNodes.push(nodes[i]);
        }
        range.collapse(true);
        return fragment;
      },
      deleteContents: function () {
        rangeContentsNodes(range, true);
        range.collapse(true);
      },
      insertNode: function (node) {
        var container = range.startContainer;
        if (container.nodeType === NODE_TYPE.TEXT_NODE) {
          var tail = container.splitText(range.startOffset);
          insertNode(container.parentNode, node, tail);
        } else {
          var reference = container.childNodes[range.startOffset] ||
            null;
          insertNode(container, node, reference);
        }
      },
      surroundContents: function (newParent) {
        var contents = range.extractContents();
        range.insertNode(newParent);
        insertNode(newParent, contents, null);
        range.selectNodeContents(newParent);
      },
      compareBoundaryPoints: function (how, other) {
        if (how === 0) {
          return rangeBoundaryOrder(
            range.startContainer, range.startOffset,
            other.startContainer, other.startOffset
          );
        }
        if (how === 1) {
          return rangeBoundaryOrder(
            range.endContainer, range.endOffset,
            other.endContainer, other.endOffset
          );
        }
        if (how === 2) {
          return rangeBoundaryOrder(
            range.endContainer, range.endOffset,
            other.startContainer, other.startOffset
          );
        }
        return rangeBoundaryOrder(
          range.startContainer, range.startOffset,
          other.endContainer, other.endOffset
        );
      },
      comparePoint: function (node, offset) {
        if (rangeBoundaryOrder(
          node, offset, range.startContainer, range.startOffset
        ) < 0) {
          return -1;
        }
        if (rangeBoundaryOrder(
          node, offset, range.endContainer, range.endOffset
        ) > 0) {
          return 1;
        }
        return 0;
      },
      isPointInRange: function (node, offset) {
        return range.comparePoint(node, offset) === 0;
      },
      intersectsNode: function (node) {
        var nodeRange = createRangeImpl(doc);
        nodeRange.selectNode(node);
        return rangeBoundaryOrder(
          range.startContainer, range.startOffset,
          nodeRange.endContainer, nodeRange.endOffset
        ) < 0 && rangeBoundaryOrder(
          range.endContainer, range.endOffset,
          nodeRange.startContainer, nodeRange.startOffset
        ) > 0;
      },
      detach: function () {},
      toString: function () {
        return rangeText(range);
      }
    };
    Object.defineProperty(range, 'collapsed', {
      enumerable: true,
      get: function () {
        return range.startContainer === range.endContainer &&
          range.startOffset === range.endOffset;
      }
    });
    Object.defineProperty(range, 'commonAncestorContainer', {
      enumerable: true,
      get: function () {
        var ancestors = ancestorsOf(range.startContainer, true);
        var current = range.endContainer;
        while (current) {
          if (ancestors.indexOf(current) !== -1) {
            return current;
          }
          current = current.parentNode;
        }
        return doc;
      }
    });
    return range;
  }

  function rangeContentsNodes(range, extract) {
    var start = range.startContainer;
    var end = range.endContainer;
    if (start === end &&
        start.nodeType === NODE_TYPE.TEXT_NODE) {
      var text = toStringValue(start.data).slice(
        range.startOffset, range.endOffset
      );
      if (extract) {
        start.deleteData(
          range.startOffset,
          range.endOffset - range.startOffset
        );
      }
      return text === ''
        ? []
        : [createTextNodeImpl(text, ownerDocumentOf(start))];
    }
    var common = range.commonAncestorContainer;
    var nodes = [];
    var children = common.childNodes.slice();
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      var childRange = createRangeImpl(ownerDocumentOf(common));
      childRange.selectNode(child);
      var startsBeforeEnd = rangeBoundaryOrder(
        childRange.startContainer, childRange.startOffset,
        range.endContainer, range.endOffset
      ) < 0;
      var endsAfterStart = rangeBoundaryOrder(
        childRange.endContainer, childRange.endOffset,
        range.startContainer, range.startOffset
      ) > 0;
      if (startsBeforeEnd && endsAfterStart) {
        if (extract && child.parentNode) {
          removeNodeFrom(child.parentNode, child);
        }
        nodes.push(child);
      }
    }
    return nodes;
  }

  function rangeText(range) {
    if (range.startContainer === range.endContainer &&
        range.startContainer.nodeType === NODE_TYPE.TEXT_NODE) {
      return toStringValue(range.startContainer.data).slice(
        range.startOffset, range.endOffset
      );
    }
    var fragment = range.cloneContents();
    return textOfNode(fragment);
  }

  function createSelectionImpl(doc) {
    var ranges = [];
    var selection = {
      anchorNode: null,
      anchorOffset: 0,
      focusNode: null,
      focusOffset: 0,
      isCollapsed: true,
      rangeCount: 0,
      type: 'None',
      getRangeAt: function (index) {
        if (index < 0 || index >= ranges.length) {
          throw domError('IndexSizeError', '選取範圍索引超出範圍');
        }
        return ranges[index];
      },
      addRange: function (range) {
        ranges.push(range);
        syncSelection();
      },
      removeRange: function (range) {
        var index = ranges.indexOf(range);
        if (index !== -1) {
          ranges.splice(index, 1);
        }
        syncSelection();
      },
      removeAllRanges: function () {
        ranges = [];
        syncSelection();
      },
      empty: function () {
        selection.removeAllRanges();
      },
      collapse: function (node, offset) {
        ranges = [];
        if (node) {
          var range = createRangeImpl(doc);
          range.setStart(node, offset || 0);
          range.collapse(true);
          ranges.push(range);
        }
        syncSelection();
      },
      setBaseAndExtent: function (
        anchorNode, anchorOffset, focusNode, focusOffset
      ) {
        var range = createRangeImpl(doc);
        range.setStart(anchorNode, anchorOffset);
        range.setEnd(focusNode, focusOffset);
        ranges = [range];
        syncSelection();
      },
      selectAllChildren: function (node) {
        var range = createRangeImpl(doc);
        range.selectNodeContents(node);
        ranges = [range];
        syncSelection();
      },
      deleteFromDocument: function () {
        for (var i = 0; i < ranges.length; i++) {
          ranges[i].deleteContents();
        }
        syncSelection();
      },
      containsNode: function (node) {
        for (var i = 0; i < ranges.length; i++) {
          if (ranges[i].intersectsNode(node)) {
            return true;
          }
        }
        return false;
      },
      toString: function () {
        return ranges.map(function (range) {
          return range.toString();
        }).join('');
      }
    };
    function syncSelection() {
      selection.rangeCount = ranges.length;
      if (ranges.length === 0) {
        selection.anchorNode = null;
        selection.focusNode = null;
        selection.anchorOffset = 0;
        selection.focusOffset = 0;
        selection.isCollapsed = true;
        selection.type = 'None';
        return;
      }
      var range = ranges[0];
      selection.anchorNode = range.startContainer;
      selection.anchorOffset = range.startOffset;
      selection.focusNode = range.endContainer;
      selection.focusOffset = range.endOffset;
      selection.isCollapsed = range.collapsed;
      selection.type = range.collapsed ? 'Caret' : 'Range';
    }
    return selection;
  }

  /* ================================================================
   * 十四、computed style fallback 與輔助查詢
   * ================================================================ */

  var INHERITED_PROPERTIES = {
    color: true,
    'font-family': true,
    'font-size': true,
    'font-style': true,
    'font-weight': true,
    'font-variant': true,
    'line-height': true,
    'letter-spacing': true,
    'word-spacing': true,
    'text-align': true,
    'text-indent': true,
    'text-transform': true,
    'white-space': true,
    visibility: true,
    cursor: true,
    direction: true,
    'list-style-type': true,
    'list-style-position': true,
    'list-style-image': true,
    'border-collapse': true,
    'border-spacing': true,
    'caption-side': true,
    'empty-cells': true,
    quotes: true,
    'tab-size': true,
    'text-shadow': true,
    'overflow-wrap': true,
    'word-break': true,
    hyphens: true
  };

  var INITIAL_STYLE_VALUES = {
    display: 'inline',
    position: 'static',
    visibility: 'visible',
    opacity: '1',
    color: 'rgb(0, 0, 0)',
    'background-color': 'rgba(0, 0, 0, 0)',
    'font-size': '16px',
    'font-weight': '400',
    'font-style': 'normal',
    'font-family': 'sans-serif',
    'line-height': 'normal',
    'text-align': 'start',
    'vertical-align': 'baseline',
    width: 'auto',
    height: 'auto',
    'min-width': 'auto',
    'min-height': 'auto',
    'max-width': 'none',
    'max-height': 'none',
    'margin-top': '0px',
    'margin-right': '0px',
    'margin-bottom': '0px',
    'margin-left': '0px',
    'padding-top': '0px',
    'padding-right': '0px',
    'padding-bottom': '0px',
    'padding-left': '0px',
    top: 'auto',
    right: 'auto',
    bottom: 'auto',
    left: 'auto',
    'z-index': 'auto',
    overflow: 'visible',
    'overflow-x': 'visible',
    'overflow-y': 'visible',
    float: 'none',
    clear: 'none',
    'box-sizing': 'content-box',
    cursor: 'auto',
    'white-space': 'normal',
    'text-decoration-line': 'none',
    'list-style-type': 'disc',
    'flex-direction': 'row',
    'flex-wrap': 'nowrap',
    'justify-content': 'normal',
    'align-items': 'normal',
    'align-content': 'normal',
    gap: 'normal',
    'row-gap': 'normal',
    'column-gap': 'normal',
    'border-top-width': 'medium',
    'border-right-width': 'medium',
    'border-bottom-width': 'medium',
    'border-left-width': 'medium',
    'border-top-style': 'none',
    'border-right-style': 'none',
    'border-bottom-style': 'none',
    'border-left-style': 'none',
    'border-radius': '0px',
    'box-shadow': 'none',
    outline: 'none',
    transform: 'none',
    transition: 'none',
    animation: 'none',
    'pointer-events': 'auto',
    'user-select': 'auto',
    resize: 'none',
    'object-fit': 'fill',
    'aspect-ratio': 'auto',
    order: '0',
    'flex-grow': '0',
    'flex-shrink': '1',
    'flex-basis': 'auto'
  };

  function computedStyleValue(element, property) {
    if (!isElementNode(element)) {
      return '';
    }
    var name = trimString(property).toLowerCase();
    if (element._computed) {
      var camel = kebabToCamel(name);
      if (element._computed[name] !== undefined) {
        return toStringValue(element._computed[name]);
      }
      if (element._computed[camel] !== undefined) {
        return toStringValue(element._computed[camel]);
      }
    }
    if (element._specified) {
      var specifiedCamel = kebabToCamel(name);
      if (element._specified[name] !== undefined) {
        return toStringValue(element._specified[name]);
      }
      if (element._specified[specifiedCamel] !== undefined) {
        return toStringValue(element._specified[specifiedCamel]);
      }
    }
    var inline = isShorthandProperty(name)
      ? composeShorthandValue(element._styleDecls, name)
      : getDeclValue(element._styleDecls, name);
    if (inline !== '' && inline !== 'inherit') {
      return inline;
    }
    if (inline === 'inherit' || INHERITED_PROPERTIES[name]) {
      var parent = element.parentElement;
      if (parent) {
        var inherited = computedStyleValue(parent, name);
        if (inherited !== '') {
          return inherited;
        }
      }
    }
    if (name === 'display') {
      if (element.hidden) {
        return 'none';
      }
      return DEFAULT_DISPLAY[element.localName] || 'inline';
    }
    if (hasOwn(INITIAL_STYLE_VALUES, name)) {
      return INITIAL_STYLE_VALUES[name];
    }
    return '';
  }

  function createComputedStyle(element) {
    var target = {};
    target.getPropertyValue = function (property) {
      return computedStyleValue(element, property);
    };
    target.getPropertyPriority = function () {
      return '';
    };
    target.item = function (index) {
      return STYLE_PROPERTIES[Number(index)]
        ? camelToKebab(STYLE_PROPERTIES[Number(index)])
        : '';
    };
    Object.defineProperty(target, 'length', {
      enumerable: true,
      get: function () {
        return STYLE_PROPERTIES.length;
      }
    });
    Object.defineProperty(target, 'cssText', {
      enumerable: true,
      get: function () {
        var parts = [];
        for (var i = 0; i < STYLE_PROPERTIES.length; i++) {
          var kebab = camelToKebab(STYLE_PROPERTIES[i]);
          var value = computedStyleValue(element, kebab);
          if (value !== '') {
            parts.push(kebab + ': ' + value + ';');
          }
        }
        return parts.join(' ');
      }
    });
    for (var p = 0; p < STYLE_PROPERTIES.length; p++) {
      (function (camel) {
        Object.defineProperty(target, camel, {
          enumerable: true,
          configurable: true,
          get: function () {
            return computedStyleValue(element, camelToKebab(camel));
          }
        });
      })(STYLE_PROPERTIES[p]);
    }
    if (typeof Proxy !== 'undefined') {
      return new Proxy(target, {
        get: function (obj, prop) {
          if (typeof prop === 'string' && !(prop in obj)) {
            if (/^[0-9]+$/.test(prop)) {
              return obj.item(Number(prop));
            }
            return computedStyleValue(element, camelToKebab(prop));
          }
          return obj[prop];
        },
        set: function () {
          return true;
        }
      });
    }
    return target;
  }

  function accessibleName(element) {
    if (!isElementNode(element)) {
      return '';
    }
    var ariaLabel = getAttributeValue(element, 'aria-label');
    if (ariaLabel && trimString(ariaLabel)) {
      return normalizeWhitespace(ariaLabel);
    }
    var labelledBy = getAttributeValue(element, 'aria-labelledby');
    var doc = ownerDocumentOf(element);
    if (labelledBy && doc) {
      var parts = splitTokens(labelledBy).map(function (id) {
        var target = getElementByIdImpl(doc, id);
        return target ? normalizeWhitespace(textOfNode(target)) : '';
      }).filter(function (part) {
        return part !== '';
      });
      if (parts.length > 0) {
        return parts.join(' ');
      }
    }
    if (element.localName === 'img') {
      var alt = getAttributeValue(element, 'alt');
      if (alt !== null) {
        return normalizeWhitespace(alt);
      }
    }
    if (LABELABLE_SET[element.localName] && element.labels &&
        element.labels.length > 0) {
      return normalizeWhitespace(textOfNode(element.labels[0]));
    }
    var title = getAttributeValue(element, 'title');
    var text = normalizeWhitespace(textOfNode(element));
    if (text) {
      return text;
    }
    if (title) {
      return normalizeWhitespace(title);
    }
    var placeholder = getAttributeValue(element, 'placeholder');
    return placeholder ? normalizeWhitespace(placeholder) : '';
  }

  /* ================================================================
   * 十五、建構子與對外 API
   * ================================================================ */

  function Node() {}
  Node.prototype = NodeProto;
  var nodeKeys = Object.keys(NODE_TYPE);
  for (var nk = 0; nk < nodeKeys.length; nk++) {
    Node[nodeKeys[nk]] = NODE_TYPE[nodeKeys[nk]];
  }
  var positionKeys = Object.keys(DOCUMENT_POSITION);
  for (var pk = 0; pk < positionKeys.length; pk++) {
    Node['DOCUMENT_POSITION_' + positionKeys[pk]] =
      DOCUMENT_POSITION[positionKeys[pk]];
  }

  function CharacterData() {}
  CharacterData.prototype = CharacterDataProto;

  function Text(data) {
    return createTextNodeImpl(data || '', null);
  }
  Text.prototype = TextProto;

  function Comment(data) {
    return createCommentImpl(data || '', null);
  }
  Comment.prototype = CommentProto;

  function Element() {}
  Element.prototype = ElementProto;

  function HTMLElement() {}
  HTMLElement.prototype = HTMLElementProto;

  function DocumentFragment() {
    return createFragmentImpl(null);
  }
  DocumentFragment.prototype = DocumentFragmentProto;

  function Document() {
    return createDocumentImpl();
  }
  Document.prototype = DocumentProto;

  function HTMLDocument() {
    return createDocumentImpl();
  }
  HTMLDocument.prototype = DocumentProto;

  function Attr() {}
  Attr.prototype = NodeProto;

  function constructorForTag(localName) {
    var name = KNOWN_TAG_MAP[localName];
    if (!name || name === 'HTMLElement') {
      return HTMLElement;
    }
    if (!hasOwn(tagConstructors, name)) {
      var ctor = function () {};
      ctor.prototype = prototypeForTag(localName);
      try {
        Object.defineProperty(ctor, 'name', { value: name });
      } catch (err) {
        ctor._name = name;
      }
      tagConstructors[name] = ctor;
    }
    return tagConstructors[name];
  }

  var customElementRegistry = {
    _definitions: {},
    define: function (name, constructor, options) {
      var key = toStringValue(name).toLowerCase();
      if (key.indexOf('-') === -1) {
        throw syntaxError('自訂元素名稱必須包含連字號：' + name);
      }
      if (hasOwn(this._definitions, key)) {
        throw domError(
          'NotSupportedError',
          '自訂元素已定義：' + key
        );
      }
      this._definitions[key] = {
        constructor: constructor,
        options: options || {},
        waiters: []
      };
    },
    get: function (name) {
      var definition = this._definitions[
        toStringValue(name).toLowerCase()
      ];
      return definition ? definition.constructor : undefined;
    },
    whenDefined: function (name) {
      var key = toStringValue(name).toLowerCase();
      if (hasOwn(this._definitions, key)) {
        return typeof Promise !== 'undefined'
          ? Promise.resolve(this._definitions[key].constructor)
          : undefined;
      }
      if (typeof Promise === 'undefined') {
        return undefined;
      }
      var registry = this;
      return new Promise(function (resolve) {
        if (!registry._pending) {
          registry._pending = {};
        }
        if (!registry._pending[key]) {
          registry._pending[key] = [];
        }
        registry._pending[key].push(resolve);
      });
    },
    upgrade: function (root) {
      return root;
    }
  };

  var originalDefine = customElementRegistry.define;
  customElementRegistry.define = function (name, constructor, options) {
    originalDefine.call(this, name, constructor, options);
    var key = toStringValue(name).toLowerCase();
    if (this._pending && this._pending[key]) {
      var waiters = this._pending[key];
      delete this._pending[key];
      for (var i = 0; i < waiters.length; i++) {
        waiters[i](constructor);
      }
    }
  };

  B.dom = {
    NODE_TYPE: NODE_TYPE,
    DOCUMENT_POSITION: DOCUMENT_POSITION,
    EVENT_PHASE: EVENT_PHASE,
    VOID_ELEMENTS: VOID_ELEMENTS.slice(),
    BOOLEAN_ATTRIBUTES: BOOLEAN_ATTRIBUTES.slice(),
    RAW_TEXT_ELEMENTS: RAW_TEXT_ELEMENTS.slice(),
    RCDATA_ELEMENTS: RCDATA_ELEMENTS.slice(),
    BLOCK_ELEMENTS: BLOCK_ELEMENTS.slice(),
    STYLE_PROPERTIES: STYLE_PROPERTIES.slice(),
    EVENT_HANDLER_PROPERTIES: EVENT_HANDLER_PROPERTIES.slice(),
    HTML_ENTITIES: HTML_ENTITIES,
    CSS_COLORS: CSS_COLORS,
    DEFAULT_DISPLAY: DEFAULT_DISPLAY,
    Node: Node,
    CharacterData: CharacterData,
    Text: Text,
    Comment: Comment,
    Element: Element,
    HTMLElement: HTMLElement,
    Document: Document,
    HTMLDocument: HTMLDocument,
    DocumentFragment: DocumentFragment,
    Attr: Attr,
    Event: Event,
    CustomEvent: CustomEvent,
    UIEvent: UIEvent,
    MouseEvent: MouseEvent,
    PointerEvent: PointerEvent,
    WheelEvent: WheelEvent,
    KeyboardEvent: KeyboardEvent,
    FocusEvent: FocusEvent,
    InputEvent: InputEvent,
    CompositionEvent: CompositionEvent,
    DragEvent: DragEvent,
    ClipboardEvent: ClipboardEvent,
    TouchEvent: TouchEvent,
    MessageEvent: MessageEvent,
    ErrorEvent: ErrorEvent,
    ProgressEvent: ProgressEvent,
    SubmitEvent: SubmitEvent,
    AnimationEvent: AnimationEvent,
    TransitionEvent: TransitionEvent,
    MutationObserver: MutationObserver,
    NodeFilter: NODE_FILTER,
    customElements: customElementRegistry,
    createElement: function (tag, doc, options) {
      return createElementNode(tag, doc || null, options);
    },
    createTextNode: function (text, doc) {
      return createTextNodeImpl(text, doc || null);
    },
    createComment: function (text, doc) {
      return createCommentImpl(text, doc || null);
    },
    createDocumentFragment: function (doc) {
      return createFragmentImpl(doc || null);
    },
    createDocument: function () {
      return createDocumentImpl();
    },
    createEvent: createEvent,
    createRange: function (doc) {
      return createRangeImpl(doc || createDocumentImpl());
    },
    createTreeWalker: function (root, whatToShow, filter) {
      return createTreeWalkerImpl(root, whatToShow, filter, false);
    },
    createNodeIterator: function (root, whatToShow, filter) {
      return createTreeWalkerImpl(root, whatToShow, filter, true);
    },
    walk: walkNodes,
    findAll: findAllNodes,
    textOf: textOfNode,
    isElement: isElementNode,
    isNode: isNode,
    isText: isTextNode,
    isComment: isCommentNode,
    isDocument: isDocumentNode,
    isFragment: isFragmentNode,
    ancestors: function (node) {
      return ancestorsOf(node, false);
    },
    compareDocumentPosition: function (a, b) {
      return a.compareDocumentPosition(b);
    },
    _mutated: mutated,
    _ensureNodeApi: ensureNodeApi,
    _flushMutationObservers: flushMutationObservers,
    escapeHtml: escapeHtmlText,
    escapeAttribute: escapeHtmlAttribute,
    decodeEntities: decodeEntities,
    encodeEntities: encodeEntities,
    normalizeColor: normalizeColor,
    isColorValue: isColorValue,
    camelToKebab: camelToKebab,
    kebabToCamel: kebabToCamel,
    parseStyleText: parseStyleText,
    serializeStyle: serializeDecls,
    expandShorthand: expandShorthand,
    serializeNode: serializeNodeFallback,
    serializeInner: serializeInnerFallback,
    parseFragmentFallback: parseFragmentFallback,
    queryAllFallback: queryAllFallback,
    matchesFallback: function (element, selector) {
      return matchesSelectorListFallback(element, selector, element);
    },
    getComputedStyle: function (element) {
      return createComputedStyle(element);
    },
    computedStyleValue: computedStyleValue,
    defaultDisplay: function (tag) {
      return DEFAULT_DISPLAY[toStringValue(tag).toLowerCase()] ||
        'inline';
    },
    isVoidElement: function (tag) {
      return !!VOID_SET[toStringValue(tag).toLowerCase()];
    },
    isBlockElement: function (tag) {
      return !!BLOCK_SET[toStringValue(tag).toLowerCase()];
    },
    constructorForTag: constructorForTag,
    accessibleName: accessibleName,
    collectFormData: collectFormData,
    DOMException: function (message, name) {
      return domError(name || 'Error', message || '');
    }
  };

  var constructorNames = {};
  for (var cn = 0; cn < KNOWN_TAGS.length; cn++) {
    var ctorName = KNOWN_TAGS[cn][1];
    if (!constructorNames[ctorName]) {
      constructorNames[ctorName] = true;
      B.dom[ctorName] = constructorForTag(KNOWN_TAGS[cn][0]);
    }
  }
})();
