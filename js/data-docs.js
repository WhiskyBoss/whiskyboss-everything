globalThis.KOS = globalThis.KOS || {};
/* WhiskyBoss Everything — 文件編輯器 (data-docs)
區塊式文字處理器：每個區塊是一個 contenteditable，與文件模型的 runs 雙向同步。
文件模型與序列化委由 KOS.data.office（createDoc / serializeDoc / deserializeDoc /
docToHTML / docToMarkdown / docFromMarkdown / docStats / buildTOC / templates / docOps）；
本檔負責全部 UI 與編輯互動，並對 office 的資料形狀做寬容正規化（欄位別名、清單
項目區塊或群組、範本陣列或物件表等），office 缺席時顯示提示並以內建後備邏輯運作。
樣式全為 inline style（不依賴 css/data.css），僅列印時注入 print stylesheet。 */
(function () {
'use strict';
var KOS = globalThis.KOS;
KOS.data = KOS.data || {};

/* ================================================================
常數與資料表
================================================================ */

var APP_ID = 'data-docs';
var STORAGE_RECENT = 'data-docs:recent';
var STORAGE_DRAFT = 'data-docs:draft';
var STORAGE_PREFS = 'data-docs:prefs';
var DEFAULT_DIR = '/home/user/Documents';
var HISTORY_LIMIT = 120;
var RECENT_LIMIT = 12;

/* 區塊類型中繼資料：label 顯示名、icon、placeholder 提示、是否為文字型區塊 */
var BLOCK_META = {
paragraph: { label: '段落', icon: '¶', placeholder: '輸入文字，或按 / 插入區塊…', text: true},
heading: { label: '標題', icon: 'H', placeholder: '標題', text: true},
quote: { label: '引言', icon: '❝', placeholder: '引言內容', text: true},
code: { label: '程式碼', icon: '</>', placeholder: '// 程式碼', text: true},
callout: { label: '提示框', icon: '💡', placeholder: '提示內容', text: true},
list: { label: '清單', icon: '☰', placeholder: '清單項目', text: false},
table: { label: '表格', icon: '▦', placeholder: '', text: false},
image: { label: '圖片', icon: '🖼', placeholder: '', text: false},
divider: { label: '分隔線', icon: '—', placeholder: '', text: false},
pagebreak: { label: '分頁符', icon: '⤵', placeholder: '', text: false}
};

/* 段落樣式下拉：value 為 type 或 type:level */
var STYLE_OPTIONS = [
{ value: 'paragraph', label: '段落'},
{ value: 'heading:1', label: '標題 1'},
{ value: 'heading:2', label: '標題 2'},
{ value: 'heading:3', label: '標題 3'},
{ value: 'heading:4', label: '標題 4'},
{ value: 'heading:5', label: '標題 5'},
{ value: 'heading:6', label: '標題 6'},
{ value: 'quote', label: '引言'},
{ value: 'code', label: '程式碼'},
{ value: 'callout', label: '提示框'}
];

var ALIGN_OPTIONS = [
{ value: 'left', label: '靠左對齊', icon: '⇤'},
{ value: 'center', label: '置中對齊', icon: '↔'},
{ value: 'right', label: '靠右對齊', icon: '⇥'},
{ value: 'justify', label: '左右對齊', icon: '☰'}
];

var FONT_FAMILIES = [
{ value: '', label: '預設字型'},
{ value: '"Microsoft JhengHei","PingFang TC","Noto Sans TC",sans-serif', label: '微軟正黑體'},
{ value: '"PMingLiU","MingLiU","Songti TC",serif', label: '新細明體'},
{ value: '"DFKai-SB","KaiTi","BiauKai",serif', label: '標楷體'},
{ value: 'Georgia,"Times New Roman",serif', label: 'Georgia'},
{ value: '"Helvetica Neue",Arial,sans-serif', label: 'Helvetica / Arial'},
{ value: '"SF Mono",Consolas,"Courier New",monospace', label: '等寬字型'}
];

var FONT_SIZES = [9, 10, 10.5, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 36, 48];

var TEXT_COLORS = [
'#1f2430', '#5b6472', '#9aa3b2', '#c62828', '#e65100', '#f9a825',
'#2e7d32', '#00838f', '#1565c0', '#4527a0', '#ad1457', '#4e342e',
'#000000', '#37474f', '#6a1b9a', '#00695c', '#283593', '#b71c1c'
];

var HIGHLIGHT_COLORS = [
'', '#fff59d', '#ffecb3', '#c8e6c9', '#bbdefb', '#f8bbd0',
'#e1bee7', '#ffe0b2', '#dcedc8', '#b2ebf2', '#f5f5f5', '#ffccbc'
];

/* 紙張尺寸（mm）：直向寬 x 高 */
var PAGE_SIZES = {
A4: { label: 'A4（210 × 297 mm）', w: 210, h: 297},
A5: { label: 'A5（148 × 210 mm）', w: 148, h: 210},
Letter: { label: 'Letter（216 × 279 mm）', w: 216, h: 279},
Legal: { label: 'Legal（216 × 356 mm）', w: 216, h: 356},
B5: { label: 'B5（176 × 250 mm）', w: 176, h: 250}
};
var MM_TO_PX = 96 / 25.4;

var MARGIN_PRESETS = [
{ id: 'normal', label: '一般（上下 2.2 / 左右 2.0 cm）', top: 2.2, bottom: 2.2, left: 2.0, right: 2.0},
{ id: 'narrow', label: '窄（1.27 cm）', top: 1.27, bottom: 1.27, left: 1.27, right: 1.27},
{ id: 'wide', label: '寬（上下 2.54 / 左右 3.18 cm）', top: 2.54, bottom: 2.54, left: 3.18, right: 3.18},
{ id: 'none', label: '無邊界（0.8 cm）', top: 0.8, bottom: 0.8, left: 0.8, right: 0.8}
];

var CALLOUT_KINDS = {
info: { label: '資訊', icon: 'ℹ️', bg: '#e3f2fd', border: '#1565c0', fg: '#0d47a1'},
tip: { label: '訣竅', icon: '💡', bg: '#e8f5e9', border: '#2e7d32', fg: '#1b5e20'},
note: { label: '備註', icon: '📝', bg: '#f3e5f5', border: '#6a1b9a', fg: '#4a148c'},
warn: { label: '警告', icon: '⚠️', bg: '#fff8e1', border: '#f9a825', fg: '#e65100'},
danger: { label: '危險', icon: '⛔', bg: '#ffebee', border: '#c62828', fg: '#b71c1c'},
success: { label: '完成', icon: '✅', bg: '#e0f2f1', border: '#00838f', fg: '#004d40'}
};

var CODE_LANGS = [
'純文字', 'JavaScript', 'TypeScript', 'Python', 'Java', 'C', 'C++', 'C#',
'Go', 'Rust', 'HTML', 'CSS', 'SQL', 'Shell', 'JSON', 'Markdown', 'WhiskyBoss Lang'
];

var EMOJI_SET = [
'😀', '😄', '😂', '🙂', '😉', '😍', '🤔', '😎', '🥳', '😴',
'👍', '👎', '👏', '🙏', '💪', '✌️', '🤝', '👀', '🧠', '❤️',
'🔥', '⭐', '✨', '🎉', '🏆', '🎯', '📌', '📎', '✏️', '📝',
'📚', '💡', '⚠️', '✅', '❌', '❓', '❗', '➡️', '⬆️', '⬇️',
'🌸', '🌿', '🍵', '☕', '🍺', '🥃', '🍜', '🍎', '🚀', '🌏',
'🇹🇼', '🏝️', '⛰️', '🌊', '☀️', '🌙', '⚡', '❄️', '🎵', '🎨'
];

var SYMBOL_SET = [
'§', '¶', '†', '‡', '•', '·', '…', '—', '–', '«', '»', '「', '」',
'『', '』', '', '〈', '〉', '《', '》', '©', '®', '™', '°',
'±', '×', '÷', '≈', '≠', '≤', '≥', '∞', '√', '∑', 'π', 'α', 'β',
'Ω', '→', '←', '↑', '↓', '↔', '⇒', '⇔', '★', '☆', '♥', '♦', '♣',
'♠', '✓', '✗', '☑', '☐', 'NT$', '¥', '€', '£', '¢', '‰', '№'
];

/* 斜線指令選單項目：keywords 供過濾（中英皆可） */
var SLASH_ITEMS = [
{ id: 'paragraph', label: '段落', icon: '¶', hint: '一般文字段落', keys: 'p paragraph duanluo 段落'},
{ id: 'heading:1', label: '標題 1', icon: 'H1', hint: '大標題', keys: 'h1 heading1 biaoti 標題'},
{ id: 'heading:2', label: '標題 2', icon: 'H2', hint: '中標題', keys: 'h2 heading2 biaoti 標題'},
{ id: 'heading:3', label: '標題 3', icon: 'H3', hint: '小標題', keys: 'h3 heading3 biaoti 標題'},
{ id: 'heading:4', label: '標題 4', icon: 'H4', hint: '四級標題', keys: 'h4 heading4 標題'},
{ id: 'list:unordered', label: '項目清單', icon: '•', hint: '無序清單', keys: 'ul list bullet qingdan 清單 項目'},
{ id: 'list:ordered', label: '編號清單', icon: '1.', hint: '有序清單', keys: 'ol numbered bianhao 編號 清單'},
{ id: 'list:checklist', label: '核取清單', icon: '☑', hint: '待辦事項', keys: 'todo check task daiban 待辦 核取'},
{ id: 'quote', label: '引言', icon: '❝', hint: '引用文字', keys: 'quote blockquote yinyan 引言'},
{ id: 'callout', label: '提示框', icon: '💡', hint: '醒目提示', keys: 'callout note tip tishi 提示'},
{ id: 'code', label: '程式碼', icon: '</>', hint: '等寬程式碼區塊', keys: 'code pre chengshi 程式碼'},
{ id: 'table', label: '表格', icon: '▦', hint: '插入 3 × 3 表格', keys: 'table grid biaoge 表格'},
{ id: 'image', label: '圖片', icon: '🖼', hint: '以網址或表情插入', keys: 'image img picture tupian 圖片'},
{ id: 'divider', label: '分隔線', icon: '—', hint: '水平分隔線', keys: 'divider hr line fenge 分隔線'},
{ id: 'pagebreak', label: '分頁符', icon: '⤵', hint: '在此分頁', keys: 'pagebreak page fenye 分頁'},
{ id: 'toc', label: '目錄區塊', icon: '☰', hint: '插入目前目錄清單', keys: 'toc contents mulu 目錄'},
{ id: 'date', label: '今天日期', icon: '📅', hint: '插入今天日期', keys: 'date today riqi 日期'}
];

var SHORTCUTS = [
['Ctrl / ⌘ + B', '粗體'], ['Ctrl / ⌘ + I', '斜體'], ['Ctrl / ⌘ + U', '底線'],
['Ctrl / ⌘ + Shift + X', '刪除線'], ['Ctrl / ⌘ + E', '行內程式碼'],
['Ctrl / ⌘ + K', '插入 / 編輯連結'], ['Ctrl / ⌘ + S', '儲存文件'],
['Ctrl / ⌘ + Shift + S', '另存新檔'], ['Ctrl / ⌘ + O', '開啟文件'],
['Ctrl / ⌘ + N', '新增文件（範本）'], ['Ctrl / ⌘ + Z', '復原'],
['Ctrl / ⌘ + Y 或 Ctrl + Shift + Z', '重做'], ['Ctrl / ⌘ + F', '尋找'],
['Ctrl / ⌘ + H', '尋找與取代'], ['Ctrl / ⌘ + P', '列印 / 匯出 PDF'],
['Ctrl / ⌘ + Alt + 1…6', '標題 1…6'], ['Ctrl / ⌘ + Alt + 0', '段落'],
['Ctrl / ⌘ + Shift + L', '項目清單'], ['Ctrl / ⌘ + Shift + 7', '編號清單'],
['Ctrl / ⌘ + Shift + 9', '核取清單'], ['Ctrl / ⌘ +] / [', '增加 / 減少縮排'],
['Ctrl / ⌘ + Shift + ↑ / ↓', '上移 / 下移區塊'],
['Ctrl / ⌘ + D', '複製區塊'], ['Ctrl / ⌘ + Shift + Backspace', '刪除區塊'],
['Enter', '分割區塊 / 新項目'], ['Shift + Enter', '區塊內換行'],
['區塊開頭 Backspace', '與上一區塊合併（或先降為段落）'],
['Tab / Shift + Tab', '清單縮排 / 表格下一格'],
['/（空區塊）', '斜線指令選單'], ['# + 空格', '轉為標題（Markdown 快捷）'],
['- 或 * + 空格', '轉為項目清單'], ['1. + 空格', '轉為編號清單'],
['> + 空格', '轉為引言'], ['``` + Enter', '轉為程式碼區塊'],
['--- + Enter', '分隔線'], ['Esc', '關閉選單 / 尋找列']
];

var HEADING_SIZES = { 1: 28, 2: 23, 3: 19, 4: 17, 5: 15, 6: 14};

/* ================================================================
通用小工具
================================================================ */

var uidSeq = 0;
function uid(prefix) {
uidSeq += 1;
return (prefix || 'b') + '-' + Date.now().toString(36) + '-' + uidSeq.toString(36) +
Math.floor(Math.random() * 1296).toString(36);
}
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v));}
function isObj(v) { return!!v && typeof v === 'object' &&!Array.isArray(v);}
function clone(v) {
if (v === undefined) return undefined;
return JSON.parse(JSON.stringify(v));
}
function esc(s) {
return String(s === undefined || s === null? '': s)
.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function pad2(n) { return n < 10? '0' + n: String(n);}
function fmtDateTime(ts) {
var d = new Date(ts);
if (isNaN(d.getTime())) return '—';
return d.getFullYear() + '/' + pad2(d.getMonth() + 1) + '/' + pad2(d.getDate()) +
' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
function fmtTime(ts) {
var d = new Date(ts);
if (isNaN(d.getTime())) return '';
return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}
function fmtNum(n) {
return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
function debounce(fn, wait) {
var t = null;
var wrapped = function () {
var args = arguments, self = this;
if (t) clearTimeout(t);
t = setTimeout(function () { t = null; fn.apply(self, args);}, wait || 250);
};
wrapped.cancel = function () { if (t) clearTimeout(t); t = null;};
return wrapped;
}

/* inline style 套用：css(el, {display:'flex',...})，值為 null 則移除 */
function css(el, styles) {
if (!el ||!styles) return el;
for (var k in styles) {
if (!Object.prototype.hasOwnProperty.call(styles, k)) continue;
var v = styles[k];
if (v === null || v === undefined) el.style[k] = '';
else el.style[k] = v;
}
return el;
}
function el(tag, styles, text, parent) {
var e = document.createElement(tag);
if (styles) css(e, styles);
if (text!== undefined && text!== null) e.textContent = text;
if (parent) parent.appendChild(e);
return e;
}
function on(target, evt, fn, opts) {
target.addEventListener(evt, fn, opts || false);
return function () { target.removeEventListener(evt, fn, opts || false);};
}
function notify(title, body, icon) {
if (typeof KOS.notify === 'function') {
try { KOS.notify(title, body, icon || '📝'); return;} catch (e) { /* 落入 console */}
}
if (typeof console!== 'undefined' && console.log) console.log('[data-docs]', title, body || '');
}
function storageGet(key, fallback) {
try {
if (KOS.storage && typeof KOS.storage.get === 'function') {
var v = KOS.storage.get(key, fallback);
return v === undefined? fallback: v;
}
} catch (e) { /* 忽略 */}
return fallback;
}
function storageSet(key, value) {
try {
if (KOS.storage && typeof KOS.storage.set === 'function') return!!KOS.storage.set(key, value);
} catch (e) { /* 忽略 */}
return false;
}
function storageRemove(key) {
try {
if (KOS.storage && typeof KOS.storage.remove === 'function') KOS.storage.remove(key);
} catch (e) { /* 忽略 */}
}

/* ================================================================
文件模型正規化（寬容接受 office core 的各種形狀）
================================================================ */

var RUN_MARK_KEYS = ['bold', 'italic', 'underline', 'strike', 'code', 'sup', 'sub'];

function normalizeRun(raw) {
if (typeof raw === 'string') return raw? { text: raw}: null;
if (!isObj(raw)) return null;
var text = raw.text;
if (typeof text!== 'string') text = raw.content;
if (typeof text!== 'string') text = raw.value;
if (typeof text!== 'string') text = '';
if (!text) return null;
var run = { text: text};
if (raw.bold || raw.b || raw.strong) run.bold = true;
if (raw.italic || raw.i || raw.em) run.italic = true;
if (raw.underline || raw.u) run.underline = true;
if (raw.strike || raw.s || raw.del || raw.strikethrough) run.strike = true;
if (raw.code) run.code = true;
if (raw.sup || raw.superscript) run.sup = true;
if (raw.sub || raw.subscript) run.sub = true;
var color = raw.color || raw.fg || raw.textColor;
if (typeof color === 'string' && color) run.color = color;
var hl = raw.highlight || raw.bg || raw.background || raw.backgroundColor;
if (typeof hl === 'string' && hl) run.highlight = hl;
var size = raw.size!== undefined? raw.size: raw.fontSize;
size = Number(size);
if (isFinite(size) && size > 0) run.size = size;
var font = raw.font || raw.fontFamily || raw.family;
if (typeof font === 'string' && font) run.font = font;
var link = raw.link || raw.href || raw.url;
if (typeof link === 'string' && link) run.link = link;
/* marks 陣列形狀：{text, marks:['bold','italic']} */
if (Array.isArray(raw.marks)) {
raw.marks.forEach(function (m) {
if (typeof m === 'string' && RUN_MARK_KEYS.indexOf(m)!== -1) run[m] = true;
else if (isObj(m) && typeof m.type === 'string') {
if (RUN_MARK_KEYS.indexOf(m.type)!== -1) run[m.type] = true;
if (m.type === 'link' && m.attrs && m.attrs.href) run.link = String(m.attrs.href);
if (m.type === 'color' && m.attrs && m.attrs.color) run.color = String(m.attrs.color);
}
});
}
if (isObj(raw.attrs)) {
if (raw.attrs.href &&!run.link) run.link = String(raw.attrs.href);
if (raw.attrs.color &&!run.color) run.color = String(raw.attrs.color);
}
return run;
}

function sameMarks(a, b) {
for (var i = 0; i < RUN_MARK_KEYS.length; i++) {
if (!!a[RUN_MARK_KEYS[i]]!==!!b[RUN_MARK_KEYS[i]]) return false;
}
return (a.color || '') === (b.color || '') &&
(a.highlight || '') === (b.highlight || '') &&
(a.size || 0) === (b.size || 0) &&
(a.font || '') === (b.font || '') &&
(a.link || '') === (b.link || '');
}

function mergeRuns(runs) {
var out = [];
(runs || []).forEach(function (r) {
if (!r ||!r.text) return;
var last = out[out.length - 1];
if (last && sameMarks(last, r)) last.text += r.text;
else out.push(clone(r));
});
return out;
}

function normalizeRuns(raw, fallbackText) {
var list = null;
if (Array.isArray(raw)) list = raw;
else if (isObj(raw)) {
if (Array.isArray(raw.runs)) list = raw.runs;
else if (Array.isArray(raw.children)) list = raw.children;
else if (Array.isArray(raw.spans)) list = raw.spans;
else if (Array.isArray(raw.inlines)) list = raw.inlines;
else if (typeof raw.text === 'string') list = [raw];
}
var runs = [];
if (list) {
list.forEach(function (r) {
var n = normalizeRun(r);
if (n) runs.push(n);
});
}
if (!runs.length && typeof fallbackText === 'string' && fallbackText) {
runs = [{ text: fallbackText}];
}
return mergeRuns(runs);
}

function runsText(runs) {
return (runs || []).map(function (r) { return r.text || '';}).join('');
}

var BLOCK_TYPE_ALIASES = {
p: 'paragraph', para: 'paragraph', text: 'paragraph', paragraph: 'paragraph',
h: 'heading', heading: 'heading', title: 'heading',
h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
quote: 'quote', blockquote: 'quote',
code: 'code', pre: 'code', codeblock: 'code',
callout: 'callout', alert: 'callout', note: 'callout',
list: 'list', ul: 'list', ol: 'list', checklist: 'list', todo: 'list',
li: 'list-item', 'list-item': 'list-item', item: 'list-item',
table: 'table', image: 'image', img: 'image', picture: 'image',
divider: 'divider', hr: 'divider', rule: 'divider', separator: 'divider',
pagebreak: 'pagebreak', 'page-break': 'pagebreak', pageBreak: 'pagebreak'
};

function normalizeAlign(v) {
return ['left', 'center', 'right', 'justify'].indexOf(v)!== -1? v: 'left';
}

function normalizeCell(raw) {
if (typeof raw === 'string') return { runs: normalizeRuns(null, raw), align: 'left'};
if (!isObj(raw)) return { runs: [], align: 'left'};
return {
runs: normalizeRuns(raw.runs || raw.children || raw, typeof raw.text === 'string'? raw.text: ''),
align: normalizeAlign(raw.align),
header:!!raw.header
};
}

function normalizeListItem(raw) {
if (typeof raw === 'string') return { id: uid('li'), runs: normalizeRuns(null, raw), checked: false, indent: 0};
if (!isObj(raw)) return { id: uid('li'), runs: [], checked: false, indent: 0};
return {
id: typeof raw.id === 'string' && raw.id? raw.id: uid('li'),
runs: normalizeRuns(raw.runs || raw.children || raw, typeof raw.text === 'string'? raw.text: ''),
checked:!!(raw.checked || raw.done),
indent: clamp(Math.round(Number(raw.indent) || 0), 0, 5)
};
}

function emptyBlock(type, opts) {
opts = opts || {};
var b = {
id: opts.id || uid('b'),
type: BLOCK_META[type]? type: 'paragraph',
align: normalizeAlign(opts.align),
indent: clamp(Math.round(Number(opts.indent) || 0), 0, 5),
runs: opts.runs? mergeRuns(clone(opts.runs)): []
};
if (b.type === 'heading') b.level = clamp(Math.round(Number(opts.level) || 1), 1, 6);
if (b.type === 'code') b.lang = opts.lang || '純文字';
if (b.type === 'callout') b.calloutKind = CALLOUT_KINDS[opts.calloutKind]? opts.calloutKind: 'info';
if (b.type === 'list') {
b.listKind = ['ordered', 'unordered', 'checklist'].indexOf(opts.listKind)!== -1
? opts.listKind: 'unordered';
b.items = Array.isArray(opts.items) && opts.items.length
? opts.items.map(normalizeListItem)
: [normalizeListItem(opts.itemText || '')];
b.runs = [];
}
if (b.type === 'table') {
var rows = opts.rows;
if (!Array.isArray(rows) ||!rows.length) {
rows = [];
var rc = clamp(Math.round(Number(opts.rowCount) || 3), 1, 30);
var cc = clamp(Math.round(Number(opts.colCount) || 3), 1, 12);
for (var r = 0; r < rc; r++) {
var row = [];
for (var c = 0; c < cc; c++) row.push({ runs: [], align: 'left', header: r === 0});
rows.push(row);
}
}
b.rows = rows.map(function (row) {
return (Array.isArray(row)? row: [row]).map(normalizeCell);
});
b.headerRow = opts.headerRow!== false;
b.colWidths = Array.isArray(opts.colWidths)? opts.colWidths.slice(): null;
b.runs = [];
}
if (b.type === 'image') {
b.src = typeof opts.src === 'string'? opts.src: '';
b.alt = typeof opts.alt === 'string'? opts.alt: '';
b.caption = typeof opts.caption === 'string'? opts.caption: '';
b.widthPct = clamp(Number(opts.widthPct) || 80, 10, 100);
b.runs = [];
}
if (b.type === 'divider' || b.type === 'pagebreak') b.runs = [];
return b;
}

function normalizeBlock(raw) {
if (typeof raw === 'string') {
return emptyBlock('paragraph', { runs: normalizeRuns(null, raw)});
}
if (!isObj(raw)) return emptyBlock('paragraph');
var rawType = String(raw.type || raw.kind || 'paragraph');
var type = BLOCK_TYPE_ALIASES[rawType] || BLOCK_TYPE_ALIASES[rawType.toLowerCase()] || 'paragraph';
var level = raw.level;
if (/^h[1-6]$/i.test(rawType)) level = Number(rawType.charAt(1));
if (type === 'list-item') {
/* 單一清單項目區塊：先轉成只有一項的清單，normalizeDoc 再合併相鄰同類 */
var kind = raw.listKind || raw.listType ||
(raw.ordered? 'ordered': (raw.checked!== undefined || raw.checklist? 'checklist': 'unordered'));
return emptyBlock('list', {
id: raw.id, align: raw.align, indent: raw.indent, listKind: kind,
items: [normalizeListItem(raw)]
});
}
if (type === 'list') {
var lk = raw.listKind || raw.listType || raw.kind2 ||
(rawType === 'ol' || raw.ordered? 'ordered'
: (rawType === 'checklist' || rawType === 'todo' || raw.checklist? 'checklist': 'unordered'));
var items = raw.items || raw.children || raw.rows;
return emptyBlock('list', {
id: raw.id, align: raw.align, indent: raw.indent, listKind: lk,
items: Array.isArray(items) && items.length? items: [raw]
});
}
if (type === 'table') {
return emptyBlock('table', {
id: raw.id, align: raw.align, rows: raw.rows || raw.cells || raw.data,
headerRow: raw.headerRow, colWidths: raw.colWidths || raw.widths
});
}
if (type === 'image') {
return emptyBlock('image', {
id: raw.id, align: raw.align || 'center',
src: raw.src || raw.url || raw.href || '',
alt: raw.alt || '', caption: raw.caption || '',
widthPct: raw.widthPct || raw.width
});
}
var runs = normalizeRuns(
raw.runs || raw.children || raw.spans || raw.inlines || raw,
typeof raw.text === 'string'? raw.text: ''
);
return emptyBlock(type, {
id: raw.id, align: raw.align, indent: raw.indent, level: level,
lang: raw.lang || raw.language, calloutKind: raw.calloutKind || raw.variant,
runs: runs
});
}

function defaultPage() {
return {
size: 'A4', orientation: 'portrait',
marginTop: 2.2, marginBottom: 2.2, marginLeft: 2.0, marginRight: 2.0,
showHeader: false, showFooter: true, showPageNumber: true,
headerText: '', footerText: ''
};
}

function normalizePage(raw) {
var page = defaultPage();
if (!isObj(raw)) return page;
if (PAGE_SIZES[raw.size]) page.size = raw.size;
if (raw.orientation === 'landscape' || raw.orientation === 'portrait') {
page.orientation = raw.orientation;
}
['marginTop', 'marginBottom', 'marginLeft', 'marginRight'].forEach(function (k) {
var v = Number(raw[k]);
if (isFinite(v)) page[k] = clamp(v, 0, 8);
});
if (isObj(raw.margins)) {
['top', 'bottom', 'left', 'right'].forEach(function (side) {
var v = Number(raw.margins[side]);
if (isFinite(v)) page['margin' + side.charAt(0).toUpperCase() + side.slice(1)] = clamp(v, 0, 8);
});
}
if (raw.showHeader!== undefined) page.showHeader =!!raw.showHeader;
if (raw.showFooter!== undefined) page.showFooter =!!raw.showFooter;
if (raw.showPageNumber!== undefined) page.showPageNumber =!!raw.showPageNumber;
if (typeof raw.headerText === 'string') page.headerText = raw.headerText;
if (typeof raw.footerText === 'string') page.footerText = raw.footerText;
if (typeof raw.header === 'string') page.headerText = raw.header;
if (typeof raw.footer === 'string') page.footerText = raw.footer;
return page;
}

function normalizeDoc(raw) {
var src = isObj(raw)? raw: {};
if (isObj(src.doc)) src = src.doc;
var rawBlocks = src.blocks || src.content || src.body || src.children || [];
if (!Array.isArray(rawBlocks)) rawBlocks = [];
var blocks = [];
rawBlocks.forEach(function (rb) {
var b = normalizeBlock(rb);
var prev = blocks[blocks.length - 1];
/* 相鄰同類清單（多半來自「一項一區塊」模型）合併成一個清單區塊 */
if (b.type === 'list' && prev && prev.type === 'list' && prev.listKind === b.listKind &&
rb && (rb.type === 'li' || rb.type === 'list-item' || rb.type === 'item')) {
prev.items = prev.items.concat(b.items);
} else {
blocks.push(b);
}
});
if (!blocks.length) blocks = [emptyBlock('paragraph')];
var meta = isObj(src.meta)? src.meta: {};
var now = Date.now();
return {
kind: 'kdoc',
version: Number(src.version) || 1,
title: typeof src.title === 'string'? src.title
: (typeof meta.title === 'string'? meta.title: '未命名文件'),
author: typeof src.author === 'string'? src.author
: (typeof meta.author === 'string'? meta.author: ''),
createdAt: Number(src.createdAt || meta.createdAt) || now,
updatedAt: Number(src.updatedAt || meta.updatedAt) || now,
page: normalizePage(src.page || src.pageSetup),
blocks: blocks
};
}

function emptyDoc(title) {
return normalizeDoc({
title: title || '未命名文件',
blocks: [
emptyBlock('heading', { level: 1, runs: []}),
emptyBlock('paragraph')
]
});
}

function blockPlainText(block) {
if (!block) return '';
if (block.type === 'list') {
return (block.items || []).map(function (it) { return runsText(it.runs);}).join('\n');
}
if (block.type === 'table') {
return (block.rows || []).map(function (row) {
return row.map(function (cell) { return runsText(cell.runs);}).join('\t');
}).join('\n');
}
if (block.type === 'image') return block.caption || block.alt || '';
if (block.type === 'divider' || block.type === 'pagebreak') return '';
return runsText(block.runs);
}

function docPlainText(doc) {
return (doc.blocks || []).map(blockPlainText).filter(function (t) { return t!== '';}).join('\n\n');
}

  /* ================================================================
     runs <-> HTML 雙向轉換
     ================================================================ */

  function runStyleText(run) {
    var parts = [];
    if (run.color) parts.push('color:' + run.color);
    if (run.highlight) parts.push('background-color:' + run.highlight);
    if (run.size) parts.push('font-size:' + run.size + 'pt');
    if (run.font) parts.push('font-family:' + run.font);
    return parts.join(';');
  }

  function runToHTML(run) {
    var html = esc(run.text).replace(/\n/g, '<br>');
    if (run.sup) html = '<sup>' + html + '</sup>';
    if (run.sub) html = '<sub>' + html + '</sub>';
    if (run.code) html = '<code>' + html + '</code>';
    if (run.strike) html = '<s>' + html + '</s>';
    if (run.underline) html = '<u>' + html + '</u>';
    if (run.italic) html = '<em>' + html + '</em>';
    if (run.bold) html = '<strong>' + html + '</strong>';
    var style = runStyleText(run);
    if (style) html = '<span style="' + esc(style) + '">' + html + '</span>';
    if (run.link) {
      html = '<a href="' + esc(run.link) + '" target="_blank" rel="noopener noreferrer">' + html + '</a>';
    }
    return html;
  }

  function runsToHTML(runs) {
    return mergeRuns(runs || []).map(runToHTML).join('');
  }

  function parseStyleMarks(styleText, marks) {
    if (!styleText) return;
    var decls = String(styleText).split(';');
    decls.forEach(function (decl) {
      var idx = decl.indexOf(':');
      if (idx === -1) return;
      var prop = decl.slice(0, idx).trim().toLowerCase();
      var val = decl.slice(idx + 1).trim();
      if (!val) return;
      if (prop === 'color') marks.color = val;
      else if (prop === 'background-color' || prop === 'background') {
        if (val !== 'transparent' && val !== 'rgba(0, 0, 0, 0)') marks.highlight = val;
      } else if (prop === 'font-size') {
        var n = parseFloat(val);
        if (isFinite(n) && n > 0) {
          marks.size = /px$/i.test(val) ? Math.round(n * 0.75 * 10) / 10 : n;
        }
      } else if (prop === 'font-family') marks.font = val;
      else if (prop === 'font-weight') {
        if (val === 'bold' || Number(val) >= 600) marks.bold = true;
      } else if (prop === 'font-style') {
        if (val === 'italic' || val === 'oblique') marks.italic = true;
      } else if (prop === 'text-decoration' || prop === 'text-decoration-line') {
        if (val.indexOf('underline') !== -1) marks.underline = true;
        if (val.indexOf('line-through') !== -1) marks.strike = true;
      }
    });
  }

  /* 把 contenteditable 的 DOM 子樹解析回 runs（繼承祖先標記） */
  function htmlNodeToRuns(node, inherited, out) {
    if (!node) return;
    if (node.nodeType === 3) {
      var text = node.nodeValue || '';
      if (text) {
        var run = clone(inherited || {});
        run.text = text;
        out.push(run);
      }
      return;
    }
    if (node.nodeType !== 1) return;
    var tag = (node.tagName || '').toUpperCase();
    if (tag === 'BR') {
      var brRun = clone(inherited || {});
      brRun.text = '\n';
      out.push(brRun);
      return;
    }
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'IMG') return;
    var marks = clone(inherited || {});
    if (tag === 'B' || tag === 'STRONG') marks.bold = true;
    else if (tag === 'I' || tag === 'EM') marks.italic = true;
    else if (tag === 'U' || tag === 'INS') marks.underline = true;
    else if (tag === 'S' || tag === 'DEL' || tag === 'STRIKE') marks.strike = true;
    else if (tag === 'CODE' || tag === 'KBD' || tag === 'SAMP') marks.code = true;
    else if (tag === 'SUP') marks.sup = true;
    else if (tag === 'SUB') marks.sub = true;
    else if (tag === 'A') {
      var href = node.getAttribute ? node.getAttribute('href') : '';
      if (href) marks.link = href;
    } else if (tag === 'FONT') {
      var fc = node.getAttribute ? node.getAttribute('color') : '';
      if (fc) marks.color = fc;
      var ff = node.getAttribute ? node.getAttribute('face') : '';
      if (ff) marks.font = ff;
    } else if (tag === 'MARK') {
      if (!marks.highlight) marks.highlight = '#fff59d';
    }
    if (node.getAttribute) parseStyleMarks(node.getAttribute('style') || '', marks);
    var isBlocky = tag === 'DIV' || tag === 'P' || tag === 'LI' || /^H[1-6]$/.test(tag);
    var before = out.length;
    var children = node.childNodes || [];
    for (var i = 0; i < children.length; i++) htmlNodeToRuns(children[i], marks, out);
    if (isBlocky && out.length > before) {
      var nl = clone(marks);
      nl.text = '\n';
      out.push(nl);
    }
  }

  function htmlToRuns(rootEl) {
    if (!rootEl || typeof document === 'undefined') return [];
    var out = [];
    var children = rootEl.childNodes || [];
    for (var i = 0; i < children.length; i++) htmlNodeToRuns(children[i], {}, out);
    /* 去掉尾端因 <br> 或區塊元素產生的多餘換行（保留使用者刻意的空行至多一個） */
    var runs = mergeRuns(out);
    while (runs.length) {
      var last = runs[runs.length - 1];
      if (last.text === '\n' && runs.length > 1) { runs.pop(); continue; }
      if (/\n$/.test(last.text) && runsText(runs).length > 1) {
        last.text = last.text.replace(/\n+$/, '');
        if (!last.text) runs.pop();
      }
      break;
    }
    return mergeRuns(runs);
  }

  function htmlStringToRuns(html) {
    if (typeof document === 'undefined') {
      var text = String(html || '').replace(/<[^>]*>/g, '');
      return text ? [{ text: text }] : [];
    }
    var holder = document.createElement('div');
    holder.innerHTML = String(html || '');
    return htmlToRuns(holder);
  }

  /* ================================================================
     runs 切分與標記套用（模型層格式化）
     ================================================================ */

  function splitRunsAt(runs, offset) {
    var left = [], right = [], pos = 0;
    (runs || []).forEach(function (run) {
      var len = run.text.length;
      if (pos + len <= offset) {
        left.push(clone(run));
      } else if (pos >= offset) {
        right.push(clone(run));
      } else {
        var cut = offset - pos;
        var l = clone(run); l.text = run.text.slice(0, cut);
        var r = clone(run); r.text = run.text.slice(cut);
        if (l.text) left.push(l);
        if (r.text) right.push(r);
      }
      pos += len;
    });
    return [mergeRuns(left), mergeRuns(right)];
  }

  function sliceRuns(runs, start, end) {
    var afterStart = splitRunsAt(runs, start)[1];
    return splitRunsAt(afterStart, Math.max(0, end - start))[0];
  }

  /* 對 [start,end) 區間設定標記；value 為 false/null 表示移除 */
  function applyMarkToRuns(runs, start, end, mark, value) {
    if (start >= end) return mergeRuns(clone(runs || []));
    var parts1 = splitRunsAt(runs, start);
    var parts2 = splitRunsAt(parts1[1], end - start);
    var mid = parts2[0].map(function (run) {
      var r = clone(run);
      if (value === false || value === null || value === undefined || value === '') delete r[mark];
      else r[mark] = value;
      return r;
    });
    return mergeRuns(parts1[0].concat(mid).concat(parts2[1]));
  }

  function replaceRangeInRuns(runs, start, end, replacementRuns) {
    var parts1 = splitRunsAt(runs, start);
    var parts2 = splitRunsAt(parts1[1], Math.max(0, end - start));
    return mergeRuns(parts1[0].concat(clone(replacementRuns || [])).concat(parts2[1]));
  }

  /* 區間內標記狀態：{all: 是否全部具備, any: 是否任一具備, value: 共同值} */
  function markStateInRuns(runs, start, end, mark) {
    var slice = sliceRuns(runs, start, end);
    if (!slice.length) {
      /* 游標處：看前一個字元的標記 */
      var before = sliceRuns(runs, Math.max(0, start - 1), start);
      var b = before[0];
      return { all: !!(b && b[mark]), any: !!(b && b[mark]), value: b ? b[mark] : undefined };
    }
    var all = true, any = false, value = slice[0][mark];
    slice.forEach(function (run) {
      if (run[mark]) any = true; else all = false;
      if (run[mark] !== value) value = undefined;
    });
    return { all: all, any: any, value: value };
  }

  function clearFormatInRuns(runs, start, end) {
    var result = mergeRuns(clone(runs || []));
    RUN_MARK_KEYS.concat(['color', 'highlight', 'size', 'font', 'link']).forEach(function (mark) {
      result = applyMarkToRuns(result, start, end, mark, false);
    });
    return result;
  }

  /* ================================================================
     後備匯出：HTML / Markdown / 純文字（office 缺席或失敗時使用）
     ================================================================ */

  function blockToHTML(block) {
    var alignStyle = block.align && block.align !== 'left'
      ? ' style="text-align:' + block.align + '"' : '';
    var inner = runsToHTML(block.runs) || '<br>';
    switch (block.type) {
      case 'heading': {
        var lv = clamp(block.level || 1, 1, 6);
        return '<h' + lv + alignStyle + '>' + inner + '</h' + lv + '>';
      }
      case 'quote':
        return '<blockquote' + alignStyle + '>' + inner + '</blockquote>';
      case 'code':
        return '<pre><code>' + esc(runsText(block.runs)) + '</code></pre>';
      case 'callout': {
        var kind = CALLOUT_KINDS[block.calloutKind] || CALLOUT_KINDS.info;
        return '<div style="background:' + kind.bg + ';border-left:4px solid ' + kind.border +
          ';padding:10px 14px;border-radius:6px;margin:10px 0">' + kind.icon + ' ' + inner + '</div>';
      }
      case 'list': {
        if (block.listKind === 'checklist') {
          return '<ul style="list-style:none;padding-left:4px">' + (block.items || []).map(function (it) {
            return '<li style="margin-left:' + (it.indent * 22) + 'px">' +
              (it.checked ? '☑' : '☐') + ' ' + (runsToHTML(it.runs) || '<br>') + '</li>';
          }).join('') + '</ul>';
        }
        var tag = block.listKind === 'ordered' ? 'ol' : 'ul';
        return '<' + tag + '>' + (block.items || []).map(function (it) {
          return '<li style="margin-left:' + (it.indent * 22) + 'px">' +
            (runsToHTML(it.runs) || '<br>') + '</li>';
        }).join('') + '</' + tag + '>';
      }
      case 'table': {
        var rowsHtml = (block.rows || []).map(function (row, ri) {
          var cells = row.map(function (cell) {
            var cellTag = (block.headerRow && ri === 0) || cell.header ? 'th' : 'td';
            var st = 'border:1px solid #c9ced6;padding:6px 10px;text-align:' + (cell.align || 'left') +
              (cellTag === 'th' ? ';background:#f0f2f5' : '');
            return '<' + cellTag + ' style="' + st + '">' + (runsToHTML(cell.runs) || '<br>') +
              '</' + cellTag + '>';
          }).join('');
          return '<tr>' + cells + '</tr>';
        }).join('');
        return '<table style="border-collapse:collapse;width:100%;margin:10px 0">' + rowsHtml + '</table>';
      }
      case 'image': {
        if (block.src && block.src.indexOf('emoji:') === 0) {
          return '<figure style="text-align:center;font-size:72px;margin:14px 0">' +
            esc(block.src.slice(6)) +
            (block.caption ? '<figcaption style="font-size:13px;color:#5b6472">' +
              esc(block.caption) + '</figcaption>' : '') + '</figure>';
        }
        if (!block.src) return '';
        return '<figure style="text-align:' + (block.align || 'center') + ';margin:14px 0">' +
          '<img src="' + esc(block.src) + '" alt="' + esc(block.alt || '') +
          '" style="max-width:' + (block.widthPct || 80) + '%;border-radius:6px">' +
          (block.caption ? '<figcaption style="font-size:13px;color:#5b6472;margin-top:6px">' +
            esc(block.caption) + '</figcaption>' : '') + '</figure>';
      }
      case 'divider':
        return '<hr style="border:none;border-top:1px solid #c9ced6;margin:18px 0">';
      case 'pagebreak':
        return '<div style="page-break-after:always"></div>';
      default:
        return '<p' + alignStyle + '>' + inner + '</p>';
    }
  }

  function docBodyHTML(doc) {
    return (doc.blocks || []).map(blockToHTML).join('\n');
  }

  function docToHTMLFallback(doc) {
    var page = doc.page || defaultPage();
    var size = PAGE_SIZES[page.size] || PAGE_SIZES.A4;
    var landscape = page.orientation === 'landscape';
    var header = page.showHeader && page.headerText
      ? '<header style="color:#5b6472;font-size:12px;border-bottom:1px solid #e2e5ea;padding-bottom:8px;margin-bottom:18px">' +
        esc(page.headerText) + '</header>' : '';
    var footer = page.showFooter && (page.footerText || page.showPageNumber)
      ? '<footer style="color:#5b6472;font-size:12px;border-top:1px solid #e2e5ea;padding-top:8px;margin-top:24px;text-align:center">' +
        esc(page.footerText || '') + '</footer>' : '';
    return '<!DOCTYPE html>\n<html lang="zh-Hant">\n<head>\n<meta charset="utf-8">\n' +
      '<title>' + esc(doc.title || '未命名文件') + '</title>\n' +
      (doc.author ? '<meta name="author" content="' + esc(doc.author) + '">\n' : '') +
      '<style>\n' +
      '@page{size:' + (landscape ? size.h : size.w) + 'mm ' + (landscape ? size.w : size.h) +
      'mm;margin:' + page.marginTop + 'cm ' + page.marginRight + 'cm ' +
      page.marginBottom + 'cm ' + page.marginLeft + 'cm}\n' +
      'body{font-family:"Microsoft JhengHei","PingFang TC","Noto Sans TC",sans-serif;' +
      'color:#1f2430;line-height:1.75;font-size:12pt;max-width:820px;margin:40px auto;padding:0 24px}\n' +
      'h1{font-size:24pt}h2{font-size:19pt}h3{font-size:16pt}h4{font-size:14pt}\n' +
      'blockquote{border-left:4px solid #c9ced6;margin:12px 0;padding:4px 16px;color:#454c59}\n' +
      'pre{background:#f4f5f7;border-radius:8px;padding:14px 16px;overflow:auto;' +
      'font-family:Consolas,"Courier New",monospace;font-size:10.5pt;line-height:1.6}\n' +
      'code{background:#eef0f3;border-radius:4px;padding:1px 5px;' +
      'font-family:Consolas,"Courier New",monospace;font-size:.92em}\n' +
      'pre code{background:none;padding:0}\n' +
      'a{color:#1565c0}\nimg{max-width:100%}\n' +
      '@media print{body{margin:0;max-width:none}}\n</style>\n</head>\n<body>\n' +
      header + docBodyHTML(doc) + '\n' + footer + '\n</body>\n</html>';
  }

  function runToMarkdown(run) {
    var text = run.text;
    if (run.code) {
      return '`' + text.replace(/`/g, '\\`') + '`';
    }
    var out = text;
    if (run.strike) out = '~~' + out + '~~';
    if (run.italic) out = '*' + out + '*';
    if (run.bold) out = '**' + out + '**';
    if (run.link) out = '[' + out + '](' + run.link + ')';
    return out;
  }

  function runsToMarkdown(runs) {
    return mergeRuns(runs || []).map(runToMarkdown).join('');
  }

  function blockToMarkdown(block) {
    switch (block.type) {
      case 'heading': {
        var lv = clamp(block.level || 1, 1, 6);
        var hashes = '';
        for (var i = 0; i < lv; i++) hashes += '#';
        return hashes + ' ' + runsToMarkdown(block.runs);
      }
      case 'quote':
        return runsToMarkdown(block.runs).split('\n').map(function (l) { return '> ' + l; }).join('\n');
      case 'code': {
        var lang = block.lang && block.lang !== '純文字' ? block.lang.toLowerCase().replace(/\s+/g, '') : '';
        return '```' + lang + '\n' + runsText(block.runs) + '\n```';
      }
      case 'callout': {
        var kind = (block.calloutKind || 'info').toUpperCase();
        return '> [!' + kind + ']\n> ' + runsToMarkdown(block.runs).replace(/\n/g, '\n> ');
      }
      case 'list': {
        var counters = {};
        return (block.items || []).map(function (it) {
          var pad = '';
          for (var p = 0; p < it.indent; p++) pad += '  ';
          var marker;
          if (block.listKind === 'checklist') marker = it.checked ? '- [x] ' : '- [ ] ';
          else if (block.listKind === 'ordered') {
            counters[it.indent] = (counters[it.indent] || 0) + 1;
            marker = counters[it.indent] + '. ';
          } else marker = '- ';
          return pad + marker + runsToMarkdown(it.runs);
        }).join('\n');
      }
      case 'table': {
        var rows = block.rows || [];
        if (!rows.length) return '';
        var lines = rows.map(function (row) {
          return '| ' + row.map(function (cell) {
            return runsToMarkdown(cell.runs).replace(/\|/g, '\\|').replace(/\n/g, ' ');
          }).join(' | ') + ' |';
        });
        var sep = '| ' + rows[0].map(function (cell) {
          if (cell.align === 'center') return ':---:';
          if (cell.align === 'right') return '---:';
          return '---';
        }).join(' | ') + ' |';
        lines.splice(1, 0, sep);
        return lines.join('\n');
      }
      case 'image': {
        if (block.src && block.src.indexOf('emoji:') === 0) {
          return block.src.slice(6) + (block.caption ? ' ' + block.caption : '');
        }
        if (!block.src) return '';
        return '![' + (block.alt || block.caption || '') + '](' + block.src + ')' +
          (block.caption ? '\n\n*' + block.caption + '*' : '');
      }
      case 'divider':
        return '---';
      case 'pagebreak':
        return '<!-- pagebreak -->';
      default:
        return runsToMarkdown(block.runs);
    }
  }

  function docToMarkdownFallback(doc) {
    var parts = [];
    if (doc.title) parts.push('<!-- ' + doc.title + (doc.author ? ' — ' + doc.author : '') + ' -->');
    (doc.blocks || []).forEach(function (b) {
      var md = blockToMarkdown(b);
      if (md !== '') parts.push(md);
    });
    return parts.join('\n\n') + '\n';
  }

  /* ---------- 後備 Markdown 解析 ---------- */

  function parseInlineMarkdown(text) {
    var runs = [];
    var rest = String(text || '');
    var patterns = [
      { re: /^\*\*([^*]+)\*\*/, mark: 'bold' },
      { re: /^__([^_]+)__/, mark: 'bold' },
      { re: /^~~([^~]+)~~/, mark: 'strike' },
      { re: /^\*([^*]+)\*/, mark: 'italic' },
      { re: /^_([^_]+)_/, mark: 'italic' },
      { re: /^`([^`]+)`/, mark: 'code' },
      { re: /^\[([^\]]+)\]\(([^)\s]+)\)/, link: true },
      { re: /^!\[([^\]]*)\]\(([^)\s]+)\)/, image: true }
    ];
    var plain = '';
    function flushPlain() {
      if (plain) { runs.push({ text: plain }); plain = ''; }
    }
    while (rest.length) {
      var matched = false;
      for (var i = 0; i < patterns.length; i++) {
        var m = rest.match(patterns[i].re);
        if (!m) continue;
        flushPlain();
        if (patterns[i].link) {
          var inner = parseInlineMarkdown(m[1]);
          inner.forEach(function (r) { r.link = m[2]; runs.push(r); });
          if (!inner.length) runs.push({ text: m[2], link: m[2] });
        } else if (patterns[i].image) {
          runs.push({ text: m[1] || m[2], link: m[2] });
        } else if (patterns[i].mark === 'code') {
          runs.push({ text: m[1], code: true });
        } else {
          var sub = parseInlineMarkdown(m[1]);
          sub.forEach(function (r) { r[patterns[i].mark] = true; runs.push(r); });
          if (!sub.length) {
            var r0 = { text: m[1] };
            r0[patterns[i].mark] = true;
            runs.push(r0);
          }
        }
        rest = rest.slice(m[0].length);
        matched = true;
        break;
      }
      if (!matched) {
        plain += rest.charAt(0);
        rest = rest.slice(1);
      }
    }
    flushPlain();
    return mergeRuns(runs);
  }

  function docFromMarkdownFallback(md, title) {
    var lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
    var blocks = [];
    var i = 0;
    var docTitle = title || '';
    function isTableSep(line) {
      return /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.indexOf('-') !== -1;
    }
    function splitRow(line) {
      var trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
      return trimmed.split('|').map(function (c) { return c.trim(); });
    }
    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) { i++; continue; }
      if (/^<!--/.test(line.trim())) { i++; continue; }
      var fence = line.match(/^```\s*(\S*)\s*$/);
      if (fence) {
        var codeLines = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) { codeLines.push(lines[i]); i++; }
        i++;
        blocks.push(emptyBlock('code', {
          lang: fence[1] || '純文字',
          runs: [{ text: codeLines.join('\n') }]
        }));
        continue;
      }
      var heading = line.match(/^(#{1,6})\s+(.*)$/);
      if (heading) {
        var hText = heading[2].trim();
        if (!docTitle && heading[1].length === 1) docTitle = hText.replace(/[*_`]/g, '');
        blocks.push(emptyBlock('heading', {
          level: heading[1].length, runs: parseInlineMarkdown(hText)
        }));
        i++;
        continue;
      }
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        blocks.push(emptyBlock('divider'));
        i++;
        continue;
      }
      if (/^<!--\s*pagebreak\s*-->$/.test(line.trim())) {
        blocks.push(emptyBlock('pagebreak'));
        i++;
        continue;
      }
      var img = line.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
      if (img) {
        blocks.push(emptyBlock('image', { src: img[2], alt: img[1], caption: img[1], align: 'center' }));
        i++;
        continue;
      }
      if (/^\s*>/.test(line)) {
        var quoteLines = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        var calloutMatch = quoteLines.length && quoteLines[0].match(/^\[!(\w+)\]\s*$/);
        if (calloutMatch && CALLOUT_KINDS[calloutMatch[1].toLowerCase()]) {
          blocks.push(emptyBlock('callout', {
            calloutKind: calloutMatch[1].toLowerCase(),
            runs: parseInlineMarkdown(quoteLines.slice(1).join('\n'))
          }));
        } else {
          blocks.push(emptyBlock('quote', { runs: parseInlineMarkdown(quoteLines.join('\n')) }));
        }
        continue;
      }
      if (line.indexOf('|') !== -1 && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        var headerCells = splitRow(line);
        var aligns = splitRow(lines[i + 1]).map(function (c) {
          if (/^:-+:$/.test(c)) return 'center';
          if (/^-+:$/.test(c)) return 'right';
          return 'left';
        });
        var rows = [headerCells.map(function (c, ci) {
          return { runs: parseInlineMarkdown(c), align: aligns[ci] || 'left', header: true };
        })];
        i += 2;
        while (i < lines.length && lines[i].indexOf('|') !== -1 && lines[i].trim()) {
          var cells = splitRow(lines[i]);
          while (cells.length < headerCells.length) cells.push('');
          rows.push(cells.slice(0, headerCells.length).map(function (c, ci) {
            return { runs: parseInlineMarkdown(c), align: aligns[ci] || 'left', header: false };
          }));
          i++;
        }
        blocks.push(emptyBlock('table', { rows: rows, headerRow: true }));
        continue;
      }
      var listMatch = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
      if (listMatch) {
        var ordered = /\d/.test(listMatch[2]);
        var items = [];
        var checklist = false;
        while (i < lines.length) {
          var lm = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
          if (!lm) break;
          var indent = clamp(Math.floor(lm[1].replace(/\t/g, '  ').length / 2), 0, 5);
          var content = lm[3];
          var check = content.match(/^\[( |x|X)\]\s+(.*)$/);
          var checked = false;
          if (check) {
            checklist = true;
            checked = check[1].toLowerCase() === 'x';
            content = check[2];
          }
          items.push({
            id: uid('li'), runs: parseInlineMarkdown(content),
            checked: checked, indent: indent
          });
          i++;
        }
        blocks.push(emptyBlock('list', {
          listKind: checklist ? 'checklist' : (ordered ? 'ordered' : 'unordered'),
          items: items
        }));
        continue;
      }
      var paraLines = [line.trim()];
      i++;
      while (i < lines.length && lines[i].trim() &&
             !/^(#{1,6})\s+/.test(lines[i]) && !/^\s*>/.test(lines[i]) &&
             !/^```/.test(lines[i]) && !/^(\s*)([-*+]|\d+[.)])\s+/.test(lines[i]) &&
             !/^\s*(-{3,}|\*{3,})\s*$/.test(lines[i])) {
        paraLines.push(lines[i].trim());
        i++;
      }
      blocks.push(emptyBlock('paragraph', { runs: parseInlineMarkdown(paraLines.join('\n')) }));
    }
    if (!blocks.length) blocks = [emptyBlock('paragraph')];
    return normalizeDoc({ title: docTitle || '匯入的文件', blocks: blocks });
  }

  /* ================================================================
     統計與目錄（後備實作）
     ================================================================ */

  function countWords(text) {
    var cjk = 0;
    var rest = String(text || '').replace(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g,
      function () { cjk++; return ' '; });
    var latin = rest.split(/[^A-Za-z0-9À-ÖØ-öø-ÿ]+/).filter(function (w) { return w; }).length;
    return { cjk: cjk, latin: latin, words: cjk + latin };
  }

  function computeStats(doc) {
    var text = docPlainText(doc);
    var wc = countWords(text);
    var stats = {
      words: wc.words,
      cjkChars: wc.cjk,
      latinWords: wc.latin,
      chars: text.length,
      charsNoSpace: text.replace(/\s/g, '').length,
      paragraphs: 0, headings: 0, listItems: 0, tables: 0, images: 0,
      blocks: (doc.blocks || []).length,
      readingMinutes: Math.max(1, Math.ceil(wc.words / 320)),
      sentences: (text.match(/[。！？.!?]+/g) || []).length
    };
    (doc.blocks || []).forEach(function (b) {
      if (b.type === 'paragraph') stats.paragraphs++;
      else if (b.type === 'heading') stats.headings++;
      else if (b.type === 'list') stats.listItems += (b.items || []).length;
      else if (b.type === 'table') stats.tables++;
      else if (b.type === 'image') stats.images++;
    });
    return stats;
  }

  function computeTOC(doc) {
    var toc = [];
    (doc.blocks || []).forEach(function (b, idx) {
      if (b.type === 'heading') {
        var text = runsText(b.runs).trim();
        toc.push({
          level: clamp(b.level || 1, 1, 6),
          text: text || '（未命名標題）',
          blockId: b.id, index: idx
        });
      }
    });
    return toc;
  }

  /* ================================================================
     KOS.data.office 轉接層（存在則優先使用，失敗自動後備）
     ================================================================ */

  function office() {
    var o = KOS.data && KOS.data.office;
    return isObj(o) || typeof o === 'function' ? o : null;
  }
  function officeReady() {
    var o = office();
    return !!(o && typeof o.createDoc === 'function' && typeof o.serializeDoc === 'function');
  }
  function officeCall(name, args) {
    var o = office();
    if (!o || typeof o[name] !== 'function') return { ok: false, value: undefined };
    try {
      return { ok: true, value: o[name].apply(o, args || []) };
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[data-docs] office.' + name + ' 失敗，改用後備邏輯：', e && e.message);
      }
      return { ok: false, value: undefined, error: e };
    }
  }

  function createDocViaOffice(title) {
    var attempts = [
      [{ title: title || '未命名文件' }],
      [title || '未命名文件'],
      []
    ];
    for (var i = 0; i < attempts.length; i++) {
      var r = officeCall('createDoc', attempts[i]);
      if (r.ok && isObj(r.value)) {
        var doc = normalizeDoc(r.value);
        if (title && (!doc.title || doc.title === '未命名文件')) doc.title = title;
        return doc;
      }
    }
    return null;
  }

  function serializeViaOffice(doc) {
    var r = officeCall('serializeDoc', [clone(doc)]);
    if (r.ok && typeof r.value === 'string' && r.value) return r.value;
    if (r.ok && isObj(r.value)) return JSON.stringify(r.value, null, 2);
    return JSON.stringify(doc, null, 2);
  }

  function deserializeViaOffice(text) {
    var r = officeCall('deserializeDoc', [text]);
    if (r.ok && isObj(r.value)) return normalizeDoc(r.value);
    try {
      var parsed = JSON.parse(text);
      if (isObj(parsed)) return normalizeDoc(parsed);
    } catch (e) { /* 不是 JSON */ }
    return null;
  }

  function htmlViaOffice(doc) {
    var r = officeCall('docToHTML', [clone(doc)]);
    if (r.ok && typeof r.value === 'string' && r.value.trim()) {
      if (/<!DOCTYPE|<html[\s>]/i.test(r.value)) return r.value;
      return docToHTMLFallback(Object.assign(clone(doc), {}))
        .replace(docBodyHTML(doc), r.value);
    }
    return docToHTMLFallback(doc);
  }

  function markdownViaOffice(doc) {
    var r = officeCall('docToMarkdown', [clone(doc)]);
    if (r.ok && typeof r.value === 'string' && r.value.trim()) return r.value;
    return docToMarkdownFallback(doc);
  }

  function fromMarkdownViaOffice(md, title) {
    var r = officeCall('docFromMarkdown', [md]);
    if (r.ok && isObj(r.value)) {
      var doc = normalizeDoc(r.value);
      if (title && (!doc.title || doc.title === '未命名文件')) doc.title = title;
      return doc;
    }
    return docFromMarkdownFallback(md, title);
  }

  function statsViaOffice(doc) {
    var local = computeStats(doc);
    var r = officeCall('docStats', [clone(doc)]);
    if (r.ok && isObj(r.value)) {
      var v = r.value;
      var pick = function (keys) {
        for (var i = 0; i < keys.length; i++) {
          var n = Number(v[keys[i]]);
          if (isFinite(n) && n >= 0) return n;
        }
        return undefined;
      };
      var words = pick(['words', 'wordCount']);
      var chars = pick(['chars', 'characters', 'charCount']);
      var paras = pick(['paragraphs', 'paragraphCount']);
      var reading = pick(['readingMinutes', 'readingTime', 'readMinutes']);
      if (words !== undefined) local.words = words;
      if (chars !== undefined) local.chars = chars;
      if (paras !== undefined) local.paragraphs = paras;
      if (reading !== undefined) local.readingMinutes = Math.max(1, Math.ceil(reading));
    }
    return local;
  }

  function tocViaOffice(doc) {
    var local = computeTOC(doc);
    var r = officeCall('buildTOC', [clone(doc)]);
    if (r.ok && Array.isArray(r.value) && r.value.length) {
      var mapped = [];
      var headingBlocks = (doc.blocks || []).filter(function (b) { return b.type === 'heading'; });
      r.value.forEach(function (entry, i) {
        if (!isObj(entry)) return;
        var text = String(entry.text || entry.title || entry.label || '').trim();
        var blockId = entry.blockId || entry.id;
        if (!blockId || !headingBlocks.some(function (b) { return b.id === blockId; })) {
          var match = headingBlocks.filter(function (b) {
            return runsText(b.runs).trim() === text;
          })[0] || headingBlocks[i];
          blockId = match ? match.id : null;
        }
        if (blockId) {
          mapped.push({
            level: clamp(Math.round(Number(entry.level) || 1), 1, 6),
            text: text || '（未命名標題）',
            blockId: blockId,
            index: typeof entry.index === 'number' ? entry.index : i
          });
        }
      });
      if (mapped.length) return mapped;
    }
    return local;
  }

  /* docOps：嘗試以 office 的文件操作完成結構變更，驗證結果不符即回復。
     回傳 true 表示已由 docOps 完成；false 表示呼叫端應自行操作。 */
  function docOpsTry(doc, candidateNames, argSets, validate) {
    var o = office();
    if (!o || !isObj(o.docOps)) return false;
    var snapshot = JSON.stringify(doc.blocks);
    for (var i = 0; i < candidateNames.length; i++) {
      var fn = o.docOps[candidateNames[i]];
      if (typeof fn !== 'function') continue;
      for (var j = 0; j < argSets.length; j++) {
        try {
          var result = fn.apply(o.docOps, argSets[j]);
          if (isObj(result) && Array.isArray(result.blocks)) {
            doc.blocks = normalizeDoc(result).blocks;
          }
          if (validate(doc)) return true;
        } catch (e) { /* 嘗試下一種簽名 */ }
        doc.blocks = JSON.parse(snapshot);
      }
    }
    doc.blocks = JSON.parse(snapshot);
    return false;
  }

  /* 範本正規化：office.templates 可能是陣列、物件表或函式 */
  function normalizeTemplates() {
    var o = office();
    var raw = null;
    if (o && o.templates !== undefined) {
      if (typeof o.templates === 'function') {
        var r = officeCall('templates', []);
        if (r.ok) raw = r.value;
      } else raw = o.templates;
    }
    var list = [];
    function pushTemplate(t, fallbackId) {
      if (!isObj(t)) return;
      list.push({
        id: String(t.id || t.key || fallbackId || uid('tpl')),
        name: String(t.name || t.title || t.label || '未命名範本'),
        desc: String(t.description || t.desc || ''),
        icon: String(t.icon || '📄'),
        make: function () {
          if (typeof t.create === 'function') {
            try { return normalizeDoc(t.create()); } catch (e) { return null; }
          }
          if (typeof t.build === 'function') {
            try { return normalizeDoc(t.build()); } catch (e) { return null; }
          }
          if (isObj(t.doc)) return normalizeDoc(clone(t.doc));
          if (Array.isArray(t.blocks)) {
            return normalizeDoc({ title: t.name || t.title, blocks: clone(t.blocks) });
          }
          if (typeof t.markdown === 'string') return fromMarkdownViaOffice(t.markdown, t.name);
          if (typeof t.content === 'string') return fromMarkdownViaOffice(t.content, t.name);
          return null;
        }
      });
    }
    if (Array.isArray(raw)) raw.forEach(function (t, i) { pushTemplate(t, 'tpl-' + i); });
    else if (isObj(raw)) {
      Object.keys(raw).forEach(function (key) {
        var t = raw[key];
        if (isObj(t) && !t.id) t = Object.assign({ id: key }, t);
        pushTemplate(t, key);
      });
    }
    return list;
  }

  /* ================================================================
     內建範本（office 未提供範本時使用）
     ================================================================ */

  function tplBlock(type, text, opts) {
    opts = opts || {};
    if (text !== undefined && text !== null && type !== 'list' && type !== 'table') {
      opts.runs = typeof text === 'string' ? parseInlineMarkdown(text) : text;
    }
    return emptyBlock(type, opts);
  }
  function tplList(kind, texts) {
    return emptyBlock('list', {
      listKind: kind,
      items: texts.map(function (t) {
        var checked = false;
        if (typeof t === 'object') { checked = !!t.checked; t = t.text; }
        return { id: uid('li'), runs: parseInlineMarkdown(t), checked: checked, indent: 0 };
      })
    });
  }

  function builtinTemplates() {
    return [
      {
        id: 'builtin-blank', name: '空白文件', icon: '📄', desc: '從零開始撰寫',
        make: function () { return emptyDoc('未命名文件'); }
      },
      {
        id: 'builtin-meeting', name: '會議紀錄', icon: '🗒️', desc: '議程、決議與待辦事項',
        make: function () {
          return normalizeDoc({
            title: '會議紀錄',
            blocks: [
              tplBlock('heading', '會議紀錄', { level: 1 }),
              tplBlock('paragraph', '**日期：**　　**地點：**　　**主持：**'),
              tplBlock('paragraph', '**出席：**'),
              tplBlock('heading', '議程', { level: 2 }),
              tplList('ordered', ['上次會議追蹤', '本週進度報告', '議題討論', '臨時動議']),
              tplBlock('heading', '討論重點', { level: 2 }),
              tplBlock('paragraph', ''),
              tplBlock('heading', '決議', { level: 2 }),
              tplList('unordered', ['']),
              tplBlock('heading', '待辦事項', { level: 2 }),
              tplList('checklist', ['（負責人）事項 — 期限']),
              tplBlock('callout', '下次會議時間：', { calloutKind: 'info' })
            ]
          });
        }
      },
      {
        id: 'builtin-report', name: '專題報告', icon: '📊', desc: '摘要、方法、結果與結論',
        make: function () {
          return normalizeDoc({
            title: '專題報告',
            blocks: [
              tplBlock('heading', '報告標題', { level: 1 }),
              tplBlock('paragraph', '作者：　　日期：', { align: 'center' }),
              tplBlock('divider'),
              tplBlock('heading', '摘要', { level: 2 }),
              tplBlock('paragraph', '以三到五句話說明研究問題、方法與主要發現。'),
              tplBlock('heading', '一、緒論', { level: 2 }),
              tplBlock('paragraph', ''),
              tplBlock('heading', '二、研究方法', { level: 2 }),
              tplBlock('paragraph', ''),
              tplBlock('heading', '三、結果與討論', { level: 2 }),
              tplBlock('paragraph', ''),
              tplBlock('heading', '四、結論', { level: 2 }),
              tplBlock('paragraph', ''),
              tplBlock('heading', '參考文獻', { level: 2 }),
              tplList('ordered', [''])
            ]
          });
        }
      },
      {
        id: 'builtin-resume', name: '履歷', icon: '💼', desc: '經歷、技能與學歷',
        make: function () {
          return normalizeDoc({
            title: '個人履歷',
            blocks: [
              tplBlock('heading', '姓名', { level: 1 }),
              tplBlock('paragraph', '職稱 · 電子郵件 · 電話 · 個人網站'),
              tplBlock('divider'),
              tplBlock('heading', '簡介', { level: 2 }),
              tplBlock('paragraph', '以兩三句話介紹專長與目標。'),
              tplBlock('heading', '工作經歷', { level: 2 }),
              tplBlock('heading', '公司名稱 — 職稱（2023 — 現在）', { level: 3 }),
              tplList('unordered', ['主要成果與量化數據', '負責專案與使用技術']),
              tplBlock('heading', '技能', { level: 2 }),
              tplList('unordered', ['程式語言：', '工具與框架：', '語言能力：']),
              tplBlock('heading', '學歷', { level: 2 }),
              tplBlock('paragraph', '學校 · 科系 · 畢業年份')
            ]
          });
        }
      },
      {
        id: 'builtin-letter', name: '正式信件', icon: '✉️', desc: '稱謂、正文與署名',
        make: function () {
          var today = new Date();
          return normalizeDoc({
            title: '信件',
            blocks: [
              tplBlock('paragraph', '敬愛的＿＿先生／女士：'),
              tplBlock('paragraph', '您好。'),
              tplBlock('paragraph', ''),
              tplBlock('paragraph', '順頌'),
              tplBlock('paragraph', '時祺'),
              tplBlock('paragraph', '＿＿＿＿ 敬上', { align: 'right' }),
              tplBlock('paragraph',
                today.getFullYear() + ' 年 ' + (today.getMonth() + 1) + ' 月 ' + today.getDate() + ' 日',
                { align: 'right' })
            ]
          });
        }
      },
      {
        id: 'builtin-proposal', name: '專案企劃', icon: '🚀', desc: '目標、時程、預算與風險',
        make: function () {
          return normalizeDoc({
            title: '專案企劃書',
            blocks: [
              tplBlock('heading', '專案企劃書', { level: 1 }),
              tplBlock('heading', '背景與動機', { level: 2 }),
              tplBlock('paragraph', ''),
              tplBlock('heading', '目標', { level: 2 }),
              tplList('unordered', ['目標一（可量化）', '目標二']),
              tplBlock('heading', '執行時程', { level: 2 }),
              emptyBlock('table', {
                rows: [
                  [{ runs: [{ text: '階段', bold: true }], align: 'left', header: true },
                   { runs: [{ text: '內容', bold: true }], align: 'left', header: true },
                   { runs: [{ text: '期限', bold: true }], align: 'left', header: true }],
                  [{ runs: [], align: 'left' }, { runs: [], align: 'left' }, { runs: [], align: 'left' }],
                  [{ runs: [], align: 'left' }, { runs: [], align: 'left' }, { runs: [], align: 'left' }]
                ],
                headerRow: true
              }),
              tplBlock('heading', '預算', { level: 2 }),
              tplBlock('paragraph', ''),
              tplBlock('heading', '風險與對策', { level: 2 }),
              tplList('unordered', ['風險：　對策：']),
              tplBlock('callout', '成功標準：在期限內達成上述量化目標。', { calloutKind: 'tip' })
            ]
          });
        }
      },
      {
        id: 'builtin-notes', name: '讀書筆記', icon: '📚', desc: '重點、引文與心得',
        make: function () {
          return normalizeDoc({
            title: '讀書筆記',
            blocks: [
              tplBlock('heading', '書名', { level: 1 }),
              tplBlock('paragraph', '**作者：**　　**閱讀日期：**　　**評分：** ☆☆☆☆☆'),
              tplBlock('heading', '一句話總結', { level: 2 }),
              tplBlock('paragraph', ''),
              tplBlock('heading', '重點整理', { level: 2 }),
              tplList('unordered', ['']),
              tplBlock('heading', '喜歡的引文', { level: 2 }),
              tplBlock('quote', ''),
              tplBlock('heading', '心得與行動', { level: 2 }),
              tplList('checklist', ['把學到的事應用在＿＿'])
            ]
          });
        }
      },
      {
        id: 'builtin-journal', name: '日記', icon: '🌙', desc: '今日回顧與感恩',
        make: function () {
          var today = new Date();
          var week = ['日', '一', '二', '三', '四', '五', '六'][today.getDay()];
          return normalizeDoc({
            title: '日記 ' + today.getFullYear() + '/' + pad2(today.getMonth() + 1) + '/' + pad2(today.getDate()),
            blocks: [
              tplBlock('heading',
                today.getFullYear() + ' 年 ' + (today.getMonth() + 1) + ' 月 ' +
                today.getDate() + ' 日（週' + week + '）', { level: 1 }),
              tplBlock('paragraph', '**天氣：**　　**心情：**'),
              tplBlock('heading', '今天發生的事', { level: 2 }),
              tplBlock('paragraph', ''),
              tplBlock('heading', '感恩三件事', { level: 2 }),
              tplList('ordered', ['', '', '']),
              tplBlock('heading', '明天最重要的一件事', { level: 2 }),
              tplList('checklist', [''])
            ]
          });
        }
      }
    ];
  }

  /* ================================================================
     編輯器 UI（每個視窗一個 closure 實例）
     ================================================================ */

  var THEME = {
    chromeBg: 'var(--kos-bg,#eef0f4)',
    barBg: 'var(--kos-surface,#fafbfc)',
    text: 'var(--kos-text,#1f2430)',
    muted: 'var(--kos-muted,#5b6472)',
    border: 'var(--kos-border,#d5d9e0)',
    accent: '#1565c0',
    accentSoft: 'rgba(21,101,192,.14)',
    hover: 'rgba(21,101,192,.10)',
    paper: '#ffffff',
    paperText: '#1f2430',
    danger: '#c62828'
  };

  function openDocs(args, win) {
    args = args || {};
    if (typeof document === 'undefined' || !win || !win.body) return null;

    var prefs = storageGet(STORAGE_PREFS, {}) || {};
    var S = {
      doc: emptyDoc(),
      path: null,
      savedFingerprint: '',
      dirty: false,
      zoom: clamp(Number(prefs.zoom) || 1, 0.4, 2.5),
      zoomFit: !!prefs.zoomFit,
      sidebar: prefs.sidebar !== false,
      guides: prefs.guides !== false,
      focusMode: false,
      readOnly: false,
      spellcheck: prefs.spellcheck !== false,
      autosaveFile: !!prefs.autosaveFile,
      history: [],
      historyIndex: -1,
      pendingCommit: null,
      pendingMarks: null,
      activeBlockId: null,
      activeItemId: null,
      activeCell: null,
      blockEls: {},
      tb: {},
      els: {},
      slash: null,
      find: { open: false, query: '', replacement: '', caseSensitive: false,
              wholeWord: false, regex: false, matches: [], current: -1 },
      destroyed: false,
      forceClose: false,
      lastAutosaveAt: 0,
      dragBlockId: null,
      officeOk: officeReady()
    };

    function fingerprint(doc) {
      var copy = clone(doc);
      delete copy.updatedAt;
      return JSON.stringify(copy);
    }
    function savePrefs() {
      storageSet(STORAGE_PREFS, {
        zoom: S.zoom, zoomFit: S.zoomFit, sidebar: S.sidebar, guides: S.guides,
        spellcheck: S.spellcheck, autosaveFile: S.autosaveFile
      });
    }

    /* ---------- 根版面 ---------- */
    var root = el('div', {
      display: 'flex', flexDirection: 'column', height: '100%', minHeight: '0',
      position: 'relative', overflow: 'hidden', background: THEME.chromeBg,
      color: THEME.text, font: '13px system-ui,"Microsoft JhengHei","PingFang TC",sans-serif',
      boxSizing: 'border-box'
    });
    win.body.appendChild(root);
    S.els.root = root;

    /* ---------- 通用 UI 元件 ---------- */
    function mkBtn(parent, label, title, fn, opts) {
      opts = opts || {};
      var b = el('button', {
        border: '1px solid transparent', background: 'transparent', color: 'inherit',
        cursor: 'pointer', padding: opts.padding || '4px 8px', borderRadius: '6px',
        fontSize: opts.fontSize || '13px', lineHeight: '1.3', whiteSpace: 'nowrap',
        fontFamily: 'inherit', fontWeight: opts.bold ? '700' : '400',
        fontStyle: opts.italic ? 'italic' : 'normal',
        textDecoration: opts.underline ? 'underline' : (opts.strike ? 'line-through' : 'none'),
        minWidth: opts.minWidth || '', flex: '0 0 auto', position: 'relative'
      }, label, parent);
      b.type = 'button';
      if (title) b.title = title;
      b.addEventListener('mouseenter', function () {
        if (!b.disabled && !b._active) b.style.background = THEME.hover;
      });
      b.addEventListener('mouseleave', function () {
        b.style.background = b._active ? THEME.accentSoft : 'transparent';
      });
      b.addEventListener('mousedown', function (e) {
        /* 工具列按鈕不搶走編輯區選取範圍 */
        if (opts.keepSelection !== false) e.preventDefault();
      });
      if (fn) b.addEventListener('click', function (e) { fn(e, b); });
      b._setActive = function (active) {
        b._active = !!active;
        b.style.background = active ? THEME.accentSoft : 'transparent';
        b.style.borderColor = active ? THEME.accent : 'transparent';
        b.style.color = active ? THEME.accent : 'inherit';
      };
      b._setDisabled = function (disabled) {
        b.disabled = !!disabled;
        b.style.opacity = disabled ? '.38' : '1';
        b.style.cursor = disabled ? 'default' : 'pointer';
      };
      return b;
    }
    function mkSep(parent) {
      return el('div', {
        width: '1px', height: '20px', background: THEME.border,
        margin: '0 4px', flex: '0 0 auto'
      }, null, parent);
    }
    function mkSelect(parent, options, title, fn, width) {
      var sel = el('select', {
        padding: '4px 5px', border: '1px solid ' + THEME.border, borderRadius: '6px',
        background: THEME.barBg, color: THEME.text, fontSize: '13px',
        fontFamily: 'inherit', width: width || 'auto', flex: '0 0 auto', cursor: 'pointer'
      }, null, parent);
      if (title) sel.title = title;
      options.forEach(function (o) {
        var opt = document.createElement('option');
        opt.value = o.value;
        opt.textContent = o.label;
        sel.appendChild(opt);
      });
      sel.addEventListener('change', function () { fn(sel.value, sel); });
      return sel;
    }
    function mkInput(parent, placeholder, width) {
      var input = el('input', {
        padding: '6px 9px', border: '1px solid ' + THEME.border, borderRadius: '7px',
        background: '#fff', color: THEME.paperText, fontSize: '13px',
        fontFamily: 'inherit', width: width || '100%', boxSizing: 'border-box', outline: 'none'
      }, null, parent);
      input.type = 'text';
      if (placeholder) input.placeholder = placeholder;
      input.addEventListener('focus', function () { input.style.borderColor = THEME.accent; });
      input.addEventListener('blur', function () { input.style.borderColor = THEME.border; });
      return input;
    }
    function mkLabel(parent, text) {
      return el('div', {
        fontSize: '12px', color: THEME.muted, margin: '10px 0 5px', fontWeight: '600'
      }, text, parent);
    }
    function primaryBtn(parent, label, fn) {
      var b = mkBtn(parent, label, '', fn, { keepSelection: false, padding: '7px 16px' });
      css(b, { background: THEME.accent, color: '#fff', borderColor: THEME.accent, fontWeight: '600' });
      b.addEventListener('mouseenter', function () { b.style.background = '#0d47a1'; });
      b.addEventListener('mouseleave', function () { b.style.background = THEME.accent; });
      return b;
    }
    function ghostBtn(parent, label, fn) {
      var b = mkBtn(parent, label, '', fn, { keepSelection: false, padding: '7px 14px' });
      css(b, { borderColor: THEME.border, background: THEME.barBg });
      return b;
    }

    /* ---------- 浮層：下拉選單 / popover / modal ---------- */
    var overlayLayer = el('div', {
      position: 'absolute', inset: '0', pointerEvents: 'none', zIndex: '300'
    }, null, root);
    var openMenuEl = null;
    var openMenuCleanup = null;

    function closeMenu() {
      if (openMenuCleanup) { openMenuCleanup(); openMenuCleanup = null; }
      if (openMenuEl && openMenuEl.parentNode) openMenuEl.parentNode.removeChild(openMenuEl);
      openMenuEl = null;
    }

    function positionFloating(elm, anchor, alignRight) {
      var rootRect = root.getBoundingClientRect();
      var aRect = anchor.getBoundingClientRect();
      overlayLayer.appendChild(elm);
      var w = elm.offsetWidth || 220;
      var h = elm.offsetHeight || 200;
      var left = alignRight ? aRect.right - rootRect.left - w : aRect.left - rootRect.left;
      var top = aRect.bottom - rootRect.top + 4;
      left = clamp(left, 6, Math.max(6, rootRect.width - w - 6));
      if (top + h > rootRect.height - 6) {
        top = Math.max(6, aRect.top - rootRect.top - h - 4);
      }
      elm.style.left = left + 'px';
      elm.style.top = top + 'px';
    }

    /* items: {label, icon, shortcut, checked, disabled, danger, sep, fn} */
    function dropdown(anchor, items, opts) {
      opts = opts || {};
      closeMenu();
      var menu = el('div', {
        position: 'absolute', minWidth: (opts.width || 230) + 'px', maxWidth: '340px',
        maxHeight: '78%', overflowY: 'auto', background: THEME.barBg, color: THEME.text,
        border: '1px solid ' + THEME.border, borderRadius: '10px',
        boxShadow: '0 14px 38px rgba(15,23,42,.28)', padding: '5px',
        pointerEvents: 'auto', zIndex: '310'
      });
      var itemEls = [];
      items.forEach(function (item) {
        if (item.sep) {
          el('div', { height: '1px', background: THEME.border, margin: '5px 8px' }, null, menu);
          return;
        }
        var row = el('div', {
          display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 9px',
          borderRadius: '7px', cursor: item.disabled ? 'default' : 'pointer',
          opacity: item.disabled ? '.42' : '1', fontSize: '13px',
          color: item.danger ? THEME.danger : 'inherit', userSelect: 'none'
        }, null, menu);
        el('span', { width: '18px', textAlign: 'center', flex: '0 0 auto', fontSize: '13px' },
          item.checked ? '✓' : (item.icon || ''), row);
        el('span', { flex: '1 1 auto', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
          item.label, row);
        if (item.shortcut) {
          el('span', { color: THEME.muted, fontSize: '11px', flex: '0 0 auto' }, item.shortcut, row);
        }
        if (!item.disabled) {
          row.addEventListener('mouseenter', function () { row.style.background = THEME.hover; });
          row.addEventListener('mouseleave', function () { row.style.background = 'transparent'; });
          row.addEventListener('mousedown', function (e) { e.preventDefault(); });
          row.addEventListener('click', function () {
            closeMenu();
            if (item.fn) item.fn();
          });
          itemEls.push({ el: row, item: item });
        }
      });
      positionFloating(menu, anchor, opts.alignRight);
      openMenuEl = menu;
      var focusIdx = -1;
      function setFocus(idx) {
        if (!itemEls.length) return;
        focusIdx = (idx + itemEls.length) % itemEls.length;
        itemEls.forEach(function (entry, i) {
          entry.el.style.background = i === focusIdx ? THEME.hover : 'transparent';
        });
      }
      var onDocDown = function (e) {
        if (!menu.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) closeMenu();
      };
      var onKey = function (e) {
        if (e.key === 'Escape') { closeMenu(); e.stopPropagation(); }
        else if (e.key === 'ArrowDown') { setFocus(focusIdx + 1); e.preventDefault(); }
        else if (e.key === 'ArrowUp') { setFocus(focusIdx - 1); e.preventDefault(); }
        else if (e.key === 'Enter' && focusIdx >= 0) {
          var chosen = itemEls[focusIdx].item;
          closeMenu();
          if (chosen.fn) chosen.fn();
          e.preventDefault();
        }
      };
      document.addEventListener('mousedown', onDocDown, true);
      document.addEventListener('keydown', onKey, true);
      openMenuCleanup = function () {
        document.removeEventListener('mousedown', onDocDown, true);
        document.removeEventListener('keydown', onKey, true);
      };
      return menu;
    }

    function popover(anchor, width, buildFn, opts) {
      opts = opts || {};
      closeMenu();
      var pop = el('div', {
        position: 'absolute', width: (width || 280) + 'px', maxWidth: '92%',
        maxHeight: '80%', overflowY: 'auto', background: THEME.barBg, color: THEME.text,
        border: '1px solid ' + THEME.border, borderRadius: '12px',
        boxShadow: '0 16px 42px rgba(15,23,42,.30)', padding: '13px 15px',
        pointerEvents: 'auto', zIndex: '310', boxSizing: 'border-box'
      });
      if (opts.title) {
        el('div', { fontWeight: '700', fontSize: '14px', marginBottom: '9px' }, opts.title, pop);
      }
      buildFn(pop, closeMenu);
      positionFloating(pop, anchor, opts.alignRight);
      openMenuEl = pop;
      var onDocDown = function (e) {
        if (!pop.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) closeMenu();
      };
      var onKey = function (e) {
        if (e.key === 'Escape') { closeMenu(); e.stopPropagation(); }
      };
      document.addEventListener('mousedown', onDocDown, true);
      document.addEventListener('keydown', onKey, true);
      openMenuCleanup = function () {
        document.removeEventListener('mousedown', onDocDown, true);
        document.removeEventListener('keydown', onKey, true);
      };
      var firstInput = pop.querySelector('input,textarea,select');
      if (firstInput) setTimeout(function () { try { firstInput.focus(); firstInput.select(); } catch (e) {} }, 30);
      return pop;
    }

    var modalLayer = el('div', {
      position: 'absolute', inset: '0', zIndex: '400', display: 'none',
      background: 'rgba(15,23,42,.48)', alignItems: 'center', justifyContent: 'center',
      padding: '18px', boxSizing: 'border-box'
    }, null, root);
    var modalStack = [];

    function modal(title, buildFn, opts) {
      opts = opts || {};
      closeMenu();
      modalLayer.style.display = 'flex';
      var box = el('div', {
        background: THEME.barBg, color: THEME.text, borderRadius: '14px',
        boxShadow: '0 24px 64px rgba(0,0,0,.42)', width: 'min(' + (opts.width || 520) + 'px,96%)',
        maxHeight: '94%', overflowY: 'auto', padding: '18px 20px', boxSizing: 'border-box'
      }, null, modalLayer);
      var head = el('div', {
        display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '6px'
      }, null, box);
      el('div', { fontWeight: '700', fontSize: '16px', flex: '1 1 auto' }, title, head);
      var entry = { box: box, onKey: null };
      function close() {
        var idx = modalStack.indexOf(entry);
        if (idx !== -1) modalStack.splice(idx, 1);
        if (entry.onKey) document.removeEventListener('keydown', entry.onKey, true);
        if (box.parentNode) box.parentNode.removeChild(box);
        if (!modalStack.length) modalLayer.style.display = 'none';
        if (opts.onClose) opts.onClose();
      }
      entry.close = close;
      var xBtn = mkBtn(head, '✕', '關閉', function () { close(); },
        { keepSelection: false, padding: '3px 8px' });
      xBtn.style.color = THEME.muted;
      var body = el('div', {}, null, box);
      entry.onKey = function (e) {
        if (e.key === 'Escape' && modalStack[modalStack.length - 1] === entry) {
          close();
          e.stopPropagation();
          e.preventDefault();
        }
      };
      document.addEventListener('keydown', entry.onKey, true);
      modalStack.push(entry);
      buildFn(body, close);
      var firstInput = body.querySelector('input,textarea,select');
      if (firstInput && opts.focus !== false) {
        setTimeout(function () { try { firstInput.focus(); firstInput.select(); } catch (e) {} }, 40);
      }
      return close;
    }
    modalLayer.addEventListener('mousedown', function (e) {
      if (e.target === modalLayer && modalStack.length) {
        modalStack[modalStack.length - 1].close();
      }
    });

    function confirmDialog(message, okLabel, danger) {
      return new Promise(function (resolve) {
        var settled = false;
        function done(v) { if (!settled) { settled = true; resolve(v); } }
        modal('請確認', function (body, close) {
          el('div', { lineHeight: '1.65', padding: '6px 0 4px', whiteSpace: 'pre-wrap' }, message, body);
          var row = el('div', {
            display: 'flex', justifyContent: 'flex-end', gap: '9px', marginTop: '16px'
          }, null, body);
          ghostBtn(row, '取消', function () { done(false); close(); });
          var ok = primaryBtn(row, okLabel || '確定', function () { done(true); close(); });
          if (danger) css(ok, { background: THEME.danger, borderColor: THEME.danger });
        }, { width: 420, onClose: function () { done(false); } });
      });
    }

    function infoDialog(title, message) {
      modal(title, function (body, close) {
        el('div', { lineHeight: '1.7', whiteSpace: 'pre-wrap', padding: '4px 0' }, message, body);
        var row = el('div', {
          display: 'flex', justifyContent: 'flex-end', marginTop: '16px'
        }, null, body);
        primaryBtn(row, '知道了', close);
      }, { width: 460 });
    }

    /* ---------- 頂欄：標題 / 作者 / 檔案動作 ---------- */
    var titleBar = el('div', {
      display: 'flex', alignItems: 'center', gap: '7px', padding: '7px 12px',
      background: THEME.barBg, borderBottom: '1px solid ' + THEME.border, flex: '0 0 auto'
    }, null, root);
    S.els.titleBar = titleBar;
    el('span', { fontSize: '19px', flex: '0 0 auto' }, '📝', titleBar);
    var titleInput = el('input', {
      border: '1px solid transparent', background: 'transparent', color: THEME.text,
      fontSize: '15px', fontWeight: '700', fontFamily: 'inherit', padding: '4px 7px',
      borderRadius: '7px', width: '230px', minWidth: '90px', outline: 'none', boxSizing: 'border-box'
    }, null, titleBar);
    titleInput.type = 'text';
    titleInput.placeholder = '未命名文件';
    titleInput.title = '文件標題';
    S.els.titleInput = titleInput;
    titleInput.addEventListener('focus', function () {
      titleInput.style.borderColor = THEME.border;
      titleInput.style.background = '#fff';
      titleInput.style.color = THEME.paperText;
    });
    titleInput.addEventListener('blur', function () {
      titleInput.style.borderColor = 'transparent';
      titleInput.style.background = 'transparent';
      titleInput.style.color = THEME.text;
      commitNow('修改標題');
    });
    titleInput.addEventListener('input', function () {
      S.doc.title = titleInput.value;
      markDirty();
      updateWindowTitle();
      syncSidebarInfo();
    });
    titleInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); focusFirstBlock(); }
    });
    var authorInput = el('input', {
      border: '1px solid transparent', background: 'transparent', color: THEME.muted,
      fontSize: '12.5px', fontFamily: 'inherit', padding: '4px 6px', borderRadius: '7px',
      width: '118px', minWidth: '60px', outline: 'none', boxSizing: 'border-box'
    }, null, titleBar);
    authorInput.type = 'text';
    authorInput.placeholder = '作者';
    authorInput.title = '文件作者';
    S.els.authorInput = authorInput;
    authorInput.addEventListener('focus', function () {
      authorInput.style.borderColor = THEME.border;
      authorInput.style.background = '#fff';
      authorInput.style.color = THEME.paperText;
    });
    authorInput.addEventListener('blur', function () {
      authorInput.style.borderColor = 'transparent';
      authorInput.style.background = 'transparent';
      authorInput.style.color = THEME.muted;
      commitNow('修改作者');
    });
    authorInput.addEventListener('input', function () {
      S.doc.author = authorInput.value;
      markDirty();
      syncSidebarInfo();
    });
    var dirtyDot = el('span', {
      color: '#e65100', fontSize: '11px', flex: '0 0 auto', visibility: 'hidden'
    }, '● 未儲存', titleBar);
    S.els.dirtyDot = dirtyDot;
    el('div', { flex: '1 1 auto' }, null, titleBar);
    if (!S.officeOk) {
      var warnBadge = el('span', {
        background: '#fff3e0', color: '#e65100', border: '1px solid #ffcc80',
        borderRadius: '999px', padding: '2px 10px', fontSize: '11.5px', flex: '0 0 auto'
      }, '⚠️ office 核心未載入，使用後備模式', titleBar);
      warnBadge.title = 'KOS.data.office 尚未就緒；編輯與存檔改用內建後備邏輯';
    }
    S.tb.openBtn = mkBtn(titleBar, '📂 開啟', '開啟文件（Ctrl+O）', function () { openDialog(); });
    S.tb.saveBtn = mkBtn(titleBar, '💾 儲存', '儲存文件（Ctrl+S）', function () { saveDocument(false); });
    S.tb.exportBtn = mkBtn(titleBar, '⬇ 匯出', '匯出 HTML / Markdown / 純文字', function (e, b) {
      dropdown(b, [
        { label: '匯出 HTML', icon: '🌐', fn: function () { exportDialog('html'); } },
        { label: '匯出 Markdown', icon: '⬇', fn: function () { exportDialog('md'); } },
        { label: '匯出純文字', icon: '📄', fn: function () { exportDialog('txt'); } },
        { sep: true },
        { label: '列印 / 匯出 PDF', icon: '🖨', shortcut: 'Ctrl+P', fn: printDocument }
      ], { alignRight: true });
    });
    S.tb.printBtn = mkBtn(titleBar, '🖨 列印', '列印（Ctrl+P）', function () { printDocument(); });

    /* ---------- 選單列 ---------- */
    var menuBar = el('div', {
      display: 'flex', alignItems: 'center', gap: '2px', padding: '2px 10px',
      background: THEME.barBg, borderBottom: '1px solid ' + THEME.border,
      flex: '0 0 auto', flexWrap: 'wrap'
    }, null, root);
    S.els.menuBar = menuBar;

    function menuButton(label, itemsFn) {
      var b = mkBtn(menuBar, label, '', function (e, btn) {
        dropdown(btn, itemsFn(), { width: 248 });
      }, { padding: '4px 10px' });
      return b;
    }

    menuButton('檔案', function () { return [
      { label: '新增文件（範本）…', icon: '✨', shortcut: 'Ctrl+N', fn: newDocumentFlow },
      { label: '開啟文件…', icon: '📂', shortcut: 'Ctrl+O', fn: openDialog },
      { label: '最近文件…', icon: '🕘', fn: recentDialog },
      { sep: true },
      { label: '儲存', icon: '💾', shortcut: 'Ctrl+S', fn: function () { saveDocument(false); } },
      { label: '另存新檔…', icon: '💾', shortcut: 'Ctrl+Shift+S', fn: function () { saveDocument(true); } },
      { label: '自動儲存至檔案', checked: S.autosaveFile, fn: function () {
          S.autosaveFile = !S.autosaveFile; savePrefs();
          notify('自動儲存', S.autosaveFile
            ? '已開啟：編輯後自動寫回目前檔案（需先儲存過）'
            : '已關閉自動儲存至檔案（草稿仍會自動保存）');
          if (S.autosaveFile) scheduleAutosave();
        } },
      { sep: true },
      { label: '匯入 Markdown…', icon: '⬆', fn: importMarkdownDialog },
      { label: '匯出 HTML…', icon: '🌐', fn: function () { exportDialog('html'); } },
      { label: '匯出 Markdown…', icon: '⬇', fn: function () { exportDialog('md'); } },
      { label: '匯出純文字…', icon: '📄', fn: function () { exportDialog('txt'); } },
      { sep: true },
      { label: '列印 / 匯出 PDF', icon: '🖨', shortcut: 'Ctrl+P', fn: printDocument },
      { label: '文件屬性…', icon: 'ℹ️', fn: propertiesDialog }
    ]; });

    menuButton('編輯', function () { return [
      { label: '復原', icon: '↩', shortcut: 'Ctrl+Z', disabled: S.historyIndex <= 0, fn: undo },
      { label: '重做', icon: '↪', shortcut: 'Ctrl+Y',
        disabled: S.historyIndex >= S.history.length - 1, fn: redo },
      { sep: true },
      { label: '剪下', icon: '✂️', shortcut: 'Ctrl+X', fn: function () { execClipboard('cut'); } },
      { label: '複製', icon: '📋', shortcut: 'Ctrl+C', fn: function () { execClipboard('copy'); } },
      { label: '貼上', icon: '📌', shortcut: 'Ctrl+V', fn: pasteFromClipboard },
      { label: '全選目前區塊', shortcut: 'Ctrl+A', fn: selectCurrentBlock },
      { sep: true },
      { label: '尋找…', icon: '🔍', shortcut: 'Ctrl+F', fn: function () { openFind(false); } },
      { label: '尋找與取代…', icon: '🔁', shortcut: 'Ctrl+H', fn: function () { openFind(true); } },
      { sep: true },
      { label: '清除格式', icon: '🧹', fn: function () { clearFormatting(); } },
      { label: '字數統計…', icon: '🔢', fn: wordCountDialog }
    ]; });

    menuButton('插入', function () { return [
      { label: '表格…', icon: '▦', fn: function () { tablePicker(S.tb.tableBtn || menuBar); } },
      { label: '圖片…', icon: '🖼', fn: imageDialog },
      { label: '連結…', icon: '🔗', shortcut: 'Ctrl+K', fn: linkDialog },
      { label: '提示框', icon: '💡', fn: function () { insertBlockOfType('callout'); } },
      { label: '程式碼區塊', icon: '</>', fn: function () { insertBlockOfType('code'); } },
      { label: '引言', icon: '❝', fn: function () { insertBlockOfType('quote'); } },
      { sep: true },
      { label: '分隔線', icon: '—', fn: function () { insertBlockOfType('divider'); } },
      { label: '分頁符', icon: '⤵', fn: function () { insertBlockOfType('pagebreak'); } },
      { label: '目錄區塊', icon: '☰', fn: insertTOCBlock },
      { sep: true },
      { label: '表情符號…', icon: '😀', fn: function () { symbolPicker(S.tb.emojiBtn || menuBar, EMOJI_SET, '插入表情符號'); } },
      { label: '特殊符號…', icon: '§', fn: function () { symbolPicker(S.tb.emojiBtn || menuBar, SYMBOL_SET, '插入特殊符號'); } },
      { label: '今天日期', icon: '📅', fn: insertDate },
      { label: '目前時間', icon: '🕘', fn: insertTime },
      { sep: true },
      { label: '頁首 / 頁尾與頁面設定…', icon: '📄', fn: pageSetupDialog }
    ]; });

    menuButton('格式', function () {
      var items = [
        { label: '粗體', icon: 'B', shortcut: 'Ctrl+B', fn: function () { toggleMark('bold'); } },
        { label: '斜體', icon: 'I', shortcut: 'Ctrl+I', fn: function () { toggleMark('italic'); } },
        { label: '底線', icon: 'U', shortcut: 'Ctrl+U', fn: function () { toggleMark('underline'); } },
        { label: '刪除線', icon: 'S', shortcut: 'Ctrl+Shift+X', fn: function () { toggleMark('strike'); } },
        { label: '行內程式碼', icon: '</>', shortcut: 'Ctrl+E', fn: function () { toggleMark('code'); } },
        { label: '上標', fn: function () { toggleMark('sup'); } },
        { label: '下標', fn: function () { toggleMark('sub'); } },
        { sep: true }
      ];
      STYLE_OPTIONS.forEach(function (o) {
        items.push({ label: o.label, fn: function () { setBlockStyle(o.value); } });
      });
      items.push({ sep: true });
      ALIGN_OPTIONS.forEach(function (o) {
        items.push({ label: o.label, icon: o.icon, fn: function () { setAlign(o.value); } });
      });
      items.push({ sep: true });
      items.push({ label: '項目清單', icon: '•', shortcut: 'Ctrl+Shift+L',
        fn: function () { toggleList('unordered'); } });
      items.push({ label: '編號清單', icon: '1.', shortcut: 'Ctrl+Shift+7',
        fn: function () { toggleList('ordered'); } });
      items.push({ label: '核取清單', icon: '☑', shortcut: 'Ctrl+Shift+9',
        fn: function () { toggleList('checklist'); } });
      items.push({ label: '增加縮排', shortcut: 'Ctrl+]', fn: function () { indentSelection(1); } });
      items.push({ label: '減少縮排', shortcut: 'Ctrl+[', fn: function () { indentSelection(-1); } });
      items.push({ sep: true });
      items.push({ label: '清除格式', icon: '🧹', fn: clearFormatting });
      return items;
    });

    menuButton('檢視', function () {
      var items = [
        { label: '目錄側欄', icon: '☰', checked: S.sidebar, fn: function () {
            S.sidebar = !S.sidebar; savePrefs(); applyChromeVisibility();
          } },
        { label: '分頁參考線', checked: S.guides, fn: function () {
            S.guides = !S.guides; savePrefs(); updateGuides();
          } },
        { label: '專注模式', icon: '🎯', checked: S.focusMode, fn: function () {
            S.focusMode = !S.focusMode; applyChromeVisibility();
          } },
        { label: '閱讀模式（唯讀）', icon: '📖', checked: S.readOnly, fn: function () {
            setReadOnly(!S.readOnly);
          } },
        { label: '拼字檢查', checked: S.spellcheck, fn: function () {
            S.spellcheck = !S.spellcheck; savePrefs(); applySpellcheck();
          } },
        { sep: true }
      ];
      [0.5, 0.75, 0.9, 1, 1.25, 1.5, 2].forEach(function (z) {
        items.push({
          label: '縮放 ' + Math.round(z * 100) + '%',
          checked: !S.zoomFit && Math.abs(S.zoom - z) < 0.01,
          fn: function () { setZoom(z, false); }
        });
      });
      items.push({ label: '適合寬度', checked: S.zoomFit, fn: function () { setZoom(S.zoom, true); } });
      items.push({ sep: true });
      items.push({ label: '頁面設定…', icon: '📄', fn: pageSetupDialog });
      items.push({ label: '文件屬性…', icon: 'ℹ️', fn: propertiesDialog });
      return items;
    });

    menuButton('說明', function () { return [
      { label: '鍵盤快捷鍵…', icon: '⌨️', fn: shortcutsDialog },
      { label: '關於文件編輯器', icon: '📝', fn: aboutDialog }
    ]; });

    el('div', { flex: '1 1 auto' }, null, menuBar);
    var menuHint = el('span', { color: THEME.muted, fontSize: '11.5px' },
      '提示：在空區塊輸入 / 可插入各種區塊', menuBar);
    S.els.menuHint = menuHint;

    /* ---------- 格式工具列 ---------- */
    var toolbar = el('div', {
      display: 'flex', alignItems: 'center', gap: '2px', padding: '5px 10px',
      background: THEME.barBg, borderBottom: '1px solid ' + THEME.border,
      flex: '0 0 auto', flexWrap: 'wrap', rowGap: '4px'
    }, null, root);
    S.els.toolbar = toolbar;

    S.tb.undo = mkBtn(toolbar, '↩', '復原（Ctrl+Z）', undo);
    S.tb.redo = mkBtn(toolbar, '↪', '重做（Ctrl+Y）', redo);
    mkSep(toolbar);
    S.tb.styleSelect = mkSelect(toolbar, STYLE_OPTIONS, '段落樣式', function (v) {
      setBlockStyle(v);
      restoreSelectionFocus();
    }, '104px');
    S.tb.fontSelect = mkSelect(toolbar, FONT_FAMILIES, '字型', function (v) {
      applyMarkValue('font', v || false);
      restoreSelectionFocus();
    }, '118px');
    S.tb.sizeSelect = mkSelect(toolbar,
      [{ value: '', label: '字級' }].concat(FONT_SIZES.map(function (s) {
        return { value: String(s), label: String(s) };
      })), '字型大小（pt）', function (v) {
        applyMarkValue('size', v ? Number(v) : false);
        restoreSelectionFocus();
      }, '72px');
    mkSep(toolbar);
    S.tb.bold = mkBtn(toolbar, 'B', '粗體（Ctrl+B）', function () { toggleMark('bold'); }, { bold: true, minWidth: '30px' });
    S.tb.italic = mkBtn(toolbar, 'I', '斜體（Ctrl+I）', function () { toggleMark('italic'); }, { italic: true, minWidth: '30px' });
    S.tb.underline = mkBtn(toolbar, 'U', '底線（Ctrl+U）', function () { toggleMark('underline'); }, { underline: true, minWidth: '30px' });
    S.tb.strike = mkBtn(toolbar, 'S', '刪除線（Ctrl+Shift+S）', function () { toggleMark('strike'); }, { strike: true, minWidth: '30px' });
    S.tb.code = mkBtn(toolbar, '</>', '行內程式碼（Ctrl+E）', function () { toggleMark('code'); },
      { fontSize: '11.5px', minWidth: '34px' });
    S.tb.colorBtn = mkBtn(toolbar, 'A', '文字顏色', function (e, b) { colorPicker(b, 'color'); },
      { bold: true, minWidth: '32px' });
    S.tb.colorBar = el('span', {
      position: 'absolute', left: '7px', right: '7px', bottom: '3px', height: '3px',
      borderRadius: '2px', background: '#c62828', pointerEvents: 'none'
    }, null, S.tb.colorBtn);
    S.tb.highlightBtn = mkBtn(toolbar, '🖍', '螢光筆標記', function (e, b) { colorPicker(b, 'highlight'); },
      { minWidth: '32px' });
    S.tb.highlightBar = el('span', {
      position: 'absolute', left: '7px', right: '7px', bottom: '3px', height: '3px',
      borderRadius: '2px', background: '#f9a825', pointerEvents: 'none'
    }, null, S.tb.highlightBtn);
    mkSep(toolbar);
    S.tb.align = {};
    ALIGN_OPTIONS.forEach(function (o) {
      S.tb.align[o.value] = mkBtn(toolbar, o.icon, o.label, function () { setAlign(o.value); },
        { minWidth: '30px' });
    });
    mkSep(toolbar);
    S.tb.listUnordered = mkBtn(toolbar, '•≡', '項目清單（Ctrl+Shift+L）',
      function () { toggleList('unordered'); }, { minWidth: '34px' });
    S.tb.listOrdered = mkBtn(toolbar, '1≡', '編號清單（Ctrl+Shift+7）',
      function () { toggleList('ordered'); }, { minWidth: '34px' });
    S.tb.listChecklist = mkBtn(toolbar, '☑', '核取清單（Ctrl+Shift+9）',
      function () { toggleList('checklist'); }, { minWidth: '32px' });
    S.tb.outdent = mkBtn(toolbar, '⇤', '減少縮排（Ctrl+[）', function () { indentSelection(-1); }, { minWidth: '30px' });
    S.tb.indent = mkBtn(toolbar, '⇥', '增加縮排（Ctrl+]）', function () { indentSelection(1); }, { minWidth: '30px' });
    mkSep(toolbar);
    S.tb.linkBtn = mkBtn(toolbar, '🔗', '插入 / 編輯連結（Ctrl+K）', function () { linkDialog(); }, { minWidth: '32px' });
    S.tb.imageBtn = mkBtn(toolbar, '🖼', '插入圖片', function () { imageDialog(); }, { minWidth: '32px' });
    S.tb.tableBtn = mkBtn(toolbar, '▦', '插入表格', function (e, b) { tablePicker(b); }, { minWidth: '32px' });
    S.tb.calloutBtn = mkBtn(toolbar, '💡', '插入提示框', function () { insertBlockOfType('callout'); }, { minWidth: '32px' });
    S.tb.dividerBtn = mkBtn(toolbar, '—', '插入分隔線', function () { insertBlockOfType('divider'); }, { minWidth: '30px' });
    S.tb.emojiBtn = mkBtn(toolbar, '😀', '插入表情符號', function (e, b) {
      symbolPicker(b, EMOJI_SET, '插入表情符號');
    }, { minWidth: '32px' });
    mkSep(toolbar);
    S.tb.clearBtn = mkBtn(toolbar, '🧹', '清除格式', function () { clearFormatting(); }, { minWidth: '32px' });
    S.tb.findBtn = mkBtn(toolbar, '🔍', '尋找與取代（Ctrl+F）', function () {
      if (S.find.open) closeFind(); else openFind(false);
    }, { minWidth: '32px' });
    el('div', { flex: '1 1 auto', minWidth: '6px' }, null, toolbar);
    S.tb.zoomOut = mkBtn(toolbar, '−', '縮小', function () { setZoom(S.zoom - 0.1, false); }, { minWidth: '28px' });
    S.tb.zoomLabel = mkBtn(toolbar, '100%', '縮放比例（點選選單）', function (e, b) {
      var items = [0.5, 0.75, 0.9, 1, 1.25, 1.5, 2].map(function (z) {
        return {
          label: Math.round(z * 100) + '%',
          checked: !S.zoomFit && Math.abs(S.zoom - z) < 0.01,
          fn: function () { setZoom(z, false); }
        };
      });
      items.push({ sep: true });
      items.push({ label: '適合寬度', checked: S.zoomFit, fn: function () { setZoom(S.zoom, true); } });
      dropdown(b, items, { width: 150, alignRight: true });
    }, { minWidth: '52px' });
    S.tb.zoomIn = mkBtn(toolbar, '＋', '放大', function () { setZoom(S.zoom + 0.1, false); }, { minWidth: '28px' });
    S.tb.sidebarBtn = mkBtn(toolbar, '☰', '切換目錄側欄', function () {
      S.sidebar = !S.sidebar; savePrefs(); applyChromeVisibility();
    }, { minWidth: '32px' });
    S.tb.pageBtn = mkBtn(toolbar, '📄', '頁面設定', function () { pageSetupDialog(); }, { minWidth: '32px' });

    /* ---------- 尋找 / 取代列 ---------- */
    var findBar = el('div', {
      display: 'none', alignItems: 'center', gap: '6px', padding: '7px 12px',
      background: '#fff8e1', borderBottom: '1px solid #ffe082', flex: '0 0 auto',
      flexWrap: 'wrap', color: THEME.paperText
    }, null, root);
    S.els.findBar = findBar;
    el('span', { fontWeight: '700' }, '🔍 尋找', findBar);
    var findInput = mkInput(findBar, '輸入要尋找的文字', '190px');
    S.els.findInput = findInput;
    var findCount = el('span', { color: THEME.muted, fontSize: '12px', minWidth: '64px' }, '', findBar);
    S.els.findCount = findCount;
    mkBtn(findBar, '↑ 上一個', '上一個（Shift+Enter）', function () { gotoMatch(-1); },
      { keepSelection: false });
    mkBtn(findBar, '↓ 下一個', '下一個（Enter）', function () { gotoMatch(1); },
      { keepSelection: false });
    var replaceWrap = el('span', { display: 'none', alignItems: 'center', gap: '6px' }, null, findBar);
    S.els.replaceWrap = replaceWrap;
    el('span', { fontWeight: '700' }, '取代為', replaceWrap);
    var replaceInput = mkInput(replaceWrap, '取代文字', '170px');
    S.els.replaceInput = replaceInput;
    mkBtn(replaceWrap, '取代', '取代目前這一處', function () { replaceCurrent(); },
      { keepSelection: false });
    mkBtn(replaceWrap, '全部取代', '取代全部符合處', function () { replaceAll(); },
      { keepSelection: false });
    var findOpts = el('span', { display: 'flex', gap: '10px', fontSize: '12px', color: THEME.muted }, null, findBar);
    function findOption(label, key) {
      var wrap = el('label', {
        display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer'
      }, null, findOpts);
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      wrap.appendChild(cb);
      el('span', {}, label, wrap);
      cb.addEventListener('change', function () {
        S.find[key] = cb.checked;
        refreshMatches(true);
      });
      return cb;
    }
    S.els.findCase = findOption('區分大小寫', 'caseSensitive');
    S.els.findWord = findOption('全字符合', 'wholeWord');
    S.els.findRegex = findOption('正規表示式', 'regex');
    el('div', { flex: '1 1 auto' }, null, findBar);
    mkBtn(findBar, '✕ 關閉', '關閉尋找列（Esc）', function () { closeFind(); },
      { keepSelection: false });
    findInput.addEventListener('input', function () {
      S.find.query = findInput.value;
      refreshMatches(true);
    });
    findInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); gotoMatch(e.shiftKey ? -1 : 1); }
      if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
    });
    replaceInput.addEventListener('input', function () { S.find.replacement = replaceInput.value; });
    replaceInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); replaceCurrent(); }
      if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
    });

    /* ---------- 主區：側欄 + 捲動頁面 ---------- */
    var mainRow = el('div', {
      display: 'flex', flex: '1 1 auto', minHeight: '0', position: 'relative'
    }, null, root);
    S.els.mainRow = mainRow;

    var sidebar = el('div', {
      width: '232px', flex: '0 0 auto', background: THEME.barBg,
      borderRight: '1px solid ' + THEME.border, overflowY: 'auto',
      padding: '12px 12px 20px', boxSizing: 'border-box'
    }, null, mainRow);
    S.els.sidebar = sidebar;
    el('div', { fontWeight: '700', fontSize: '13px', marginBottom: '7px' }, '☰ 目錄', sidebar);
    var tocList = el('div', {}, null, sidebar);
    S.els.tocList = tocList;
    el('div', {
      fontWeight: '700', fontSize: '13px', margin: '18px 0 7px',
      borderTop: '1px solid ' + THEME.border, paddingTop: '14px'
    }, 'ℹ️ 文件資訊', sidebar);
    var sideInfo = el('div', { fontSize: '12px', color: THEME.muted, lineHeight: '1.75' }, null, sidebar);
    S.els.sideInfo = sideInfo;
    el('div', {
      fontWeight: '700', fontSize: '13px', margin: '18px 0 7px',
      borderTop: '1px solid ' + THEME.border, paddingTop: '14px'
    }, '🕘 最近文件', sidebar);
    var recentList = el('div', {}, null, sidebar);
    S.els.recentList = recentList;

    var scrollWrap = el('div', {
      flex: '1 1 auto', minWidth: '0', overflow: 'auto', position: 'relative',
      background: 'var(--kos-surface-muted,#dfe3ea)', padding: '26px 18px 60px',
      boxSizing: 'border-box'
    }, null, mainRow);
    S.els.scrollWrap = scrollWrap;
    var pageSizer = el('div', { margin: '0 auto', position: 'relative' }, null, scrollWrap);
    S.els.pageSizer = pageSizer;
    var page = el('div', {
      background: THEME.paper, color: THEME.paperText, position: 'absolute',
      left: '0', top: '0', transformOrigin: 'top left', boxSizing: 'border-box',
      boxShadow: '0 6px 28px rgba(15,23,42,.28)', borderRadius: '3px'
    }, null, pageSizer);
    S.els.page = page;
    var guidesLayer = el('div', {
      position: 'absolute', inset: '0', pointerEvents: 'none', zIndex: '1'
    }, null, page);
    S.els.guidesLayer = guidesLayer;
    var headerEl = el('div', {
      position: 'relative', zIndex: '2', color: '#7a828f', fontSize: '12px',
      borderBottom: '1px dashed #d5d9e0', paddingBottom: '7px', marginBottom: '16px',
      display: 'none', outline: 'none', minHeight: '18px'
    }, null, page);
    headerEl.contentEditable = 'true';
    headerEl.dataset.role = 'page-header';
    headerEl.title = '頁首（可用 {標題} {作者} {日期} {頁碼}）';
    S.els.headerEl = headerEl;
    var blocksEl = el('div', { position: 'relative', zIndex: '2' }, null, page);
    S.els.blocksEl = blocksEl;
    var footerEl = el('div', {
      position: 'relative', zIndex: '2', color: '#7a828f', fontSize: '12px',
      borderTop: '1px dashed #d5d9e0', paddingTop: '7px', marginTop: '20px',
      display: 'none', outline: 'none', minHeight: '18px', textAlign: 'center'
    }, null, page);
    footerEl.contentEditable = 'true';
    footerEl.dataset.role = 'page-footer';
    footerEl.title = '頁尾（可用 {標題} {作者} {日期} {頁碼}）';
    S.els.footerEl = footerEl;
    var addBlockRow = el('div', {
      position: 'relative', zIndex: '2', marginTop: '10px', display: 'flex', gap: '6px',
      flexWrap: 'wrap'
    }, null, page);
    S.els.addBlockRow = addBlockRow;
    [
      ['＋ 段落', 'paragraph'], ['＋ 標題', 'heading'], ['＋ 清單', 'list:unordered'],
      ['＋ 表格', 'table'], ['＋ 圖片', 'image'], ['＋ 提示框', 'callout']
    ].forEach(function (pair) {
      var b = mkBtn(addBlockRow, pair[0], '在文末新增區塊', function () {
        if (pair[1] === 'table') insertTableAtEnd(3, 3);
        else if (pair[1] === 'image') imageDialog(true);
        else if (pair[1].indexOf('list:') === 0) insertBlockOfType('list', pair[1].split(':')[1], true);
        else insertBlockOfType(pair[1], null, true);
      }, { keepSelection: false, fontSize: '12px', padding: '4px 10px' });
      css(b, { borderColor: '#d5d9e0', color: '#5b6472', background: '#fafbfc' });
    });

    /* 專注模式的浮動離開按鈕 */
    var focusExit = mkBtn(root, '🎯 離開專注模式', '顯示工具列與側欄', function () {
      S.focusMode = false;
      applyChromeVisibility();
    }, { keepSelection: false, fontSize: '12px', padding: '6px 12px' });
    css(focusExit, {
      position: 'absolute', top: '12px', right: '16px', zIndex: '250', display: 'none',
      background: THEME.barBg, borderColor: THEME.border,
      boxShadow: '0 6px 20px rgba(15,23,42,.25)'
    });
    S.els.focusExit = focusExit;

    /* ---------- 狀態列 ---------- */
    var statusBar = el('div', {
      display: 'flex', alignItems: 'center', gap: '16px', padding: '5px 14px',
      background: THEME.barBg, borderTop: '1px solid ' + THEME.border,
      fontSize: '12px', color: THEME.muted, flex: '0 0 auto', flexWrap: 'wrap'
    }, null, root);
    S.els.statusBar = statusBar;
    S.els.statusWords = el('span', { cursor: 'pointer', title: '字數統計' }, '', statusBar);
    S.els.statusWords.title = '點選查看字數統計';
    S.els.statusWords.addEventListener('click', wordCountDialog);
    S.els.statusPages = el('span', {}, '', statusBar);
    S.els.statusBlocks = el('span', {}, '', statusBar);
    S.els.statusSelection = el('span', { color: THEME.accent }, '', statusBar);
    el('div', { flex: '1 1 auto' }, null, statusBar);
    S.els.statusSave = el('span', {}, '', statusBar);
    S.els.statusPath = el('span', {
      maxWidth: '320px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
    }, '', statusBar);
    S.els.statusZoom = el('span', {}, '', statusBar);

    /* ================================================================
       文件狀態：載入、歷史、dirty、自動儲存
       ================================================================ */

    function updateWindowTitle() {
      if (win.setTitle) {
        try {
          win.setTitle((S.dirty ? '● ' : '') + (S.doc.title || '未命名文件') + ' — 文件編輯器');
        } catch (e) { /* 忽略 */ }
      }
      dirtyDot.style.visibility = S.dirty ? 'visible' : 'hidden';
    }

    function markDirty() {
      S.doc.updatedAt = Date.now();
      S.dirty = fingerprint(S.doc) !== S.savedFingerprint;
      updateWindowTitle();
      updateStatusSave();
      scheduleAutosave();
    }

    var autosaveTimer = null;
    function scheduleAutosave() {
      if (autosaveTimer) clearTimeout(autosaveTimer);
      autosaveTimer = setTimeout(function () {
        autosaveTimer = null;
        if (S.destroyed) return;
        var ok = storageSet(STORAGE_DRAFT, {
          doc: clone(S.doc), path: S.path, savedAt: Date.now()
        });
        S.lastAutosaveAt = Date.now();
        if (S.autosaveFile && S.path && S.dirty) {
          try {
            writeFile(S.path, serializeViaOffice(S.doc));
            S.savedFingerprint = fingerprint(S.doc);
            S.dirty = false;
            pushRecent(S.path, S.doc.title);
            updateWindowTitle();
          } catch (e) { /* 檔案自動儲存失敗不打擾編輯 */ }
        }
        updateStatusSave(ok);
      }, 900);
    }

    function updateStatusSave(draftOk) {
      if (!S.els.statusSave) return;
      var text;
      if (S.dirty) text = '✏️ 編輯中…';
      else text = '✓ 已儲存';
      if (S.lastAutosaveAt) {
        text += ' · 草稿自動儲存 ' + fmtTime(S.lastAutosaveAt) +
          (draftOk === false ? '（失敗）' : '');
      }
      S.els.statusSave.textContent = text;
      S.els.statusPath.textContent = S.path || '尚未儲存至檔案';
      S.els.statusPath.title = S.path || '';
    }

    function snapshot() {
      var info = getSelectionInfo();
      return {
        doc: clone(S.doc),
        caret: info ? {
          blockId: info.startUnit.blockId,
          itemId: info.startUnit.itemId || null,
          cell: info.startUnit.cell || null,
          offset: info.startOffset
        } : (S.activeBlockId ? { blockId: S.activeBlockId, offset: 0 } : null)
      };
    }

    function resetHistory() {
      S.history = [snapshot()];
      S.historyIndex = 0;
      updateUndoButtons();
    }

    function commitNow(label) {
      if (S.pendingCommit) { clearTimeout(S.pendingCommit); S.pendingCommit = null; }
      var snap = snapshot();
      var top = S.history[S.historyIndex];
      if (top && fingerprint(top.doc) === fingerprint(snap.doc)) {
        updateUndoButtons();
        return false;
      }
      S.history = S.history.slice(0, S.historyIndex + 1);
      S.history.push(snap);
      if (S.history.length > HISTORY_LIMIT) S.history.shift();
      S.historyIndex = S.history.length - 1;
      updateUndoButtons();
      return true;
    }

    function scheduleCommit() {
      if (S.pendingCommit) clearTimeout(S.pendingCommit);
      S.pendingCommit = setTimeout(function () {
        S.pendingCommit = null;
        if (!S.destroyed) commitNow('輸入');
      }, 900);
    }

    function flushCommit() {
      if (S.pendingCommit) commitNow('輸入');
    }

    function updateUndoButtons() {
      if (S.tb.undo) S.tb.undo._setDisabled(S.historyIndex <= 0);
      if (S.tb.redo) S.tb.redo._setDisabled(S.historyIndex >= S.history.length - 1);
    }

    function restoreSnapshot(snap) {
      S.doc = normalizeDoc(clone(snap.doc));
      S.pendingMarks = null;
      renderAll();
      syncTitleInputs();
      markDirty();
      updateUndoButtons();
      if (snap.caret && snap.caret.blockId) {
        focusUnit(snap.caret.blockId, snap.caret.itemId, snap.caret.cell, snap.caret.offset || 0);
      }
    }

    function undo() {
      flushCommit();
      if (S.historyIndex <= 0) return;
      S.historyIndex--;
      restoreSnapshot(S.history[S.historyIndex]);
    }
    function redo() {
      flushCommit();
      if (S.historyIndex >= S.history.length - 1) return;
      S.historyIndex++;
      restoreSnapshot(S.history[S.historyIndex]);
    }

    function setDoc(doc, path, opts) {
      opts = opts || {};
      S.doc = normalizeDoc(clone(doc));
      S.path = path || null;
      S.pendingMarks = null;
      S.activeBlockId = S.doc.blocks.length ? S.doc.blocks[0].id : null;
      S.activeItemId = null;
      S.activeCell = null;
      S.savedFingerprint = opts.dirty ? '' : fingerprint(S.doc);
      S.dirty = !!opts.dirty;
      S.lastAutosaveAt = 0;
      renderAll();
      syncTitleInputs();
      resetHistory();
      updateWindowTitle();
      updateStatusSave();
      if (S.path) pushRecent(S.path, S.doc.title);
      scheduleAutosave();
    }

    function syncTitleInputs() {
      if (document.activeElement !== titleInput) titleInput.value = S.doc.title || '';
      if (document.activeElement !== authorInput) authorInput.value = S.doc.author || '';
      syncSidebarInfo();
    }

    function syncSidebarInfo() {
      if (!S.els.sideInfo) return;
      var page = S.doc.page || defaultPage();
      var lines = [
        '標題：' + (S.doc.title || '未命名文件'),
        '作者：' + (S.doc.author || '（未填）'),
        '建立：' + fmtDateTime(S.doc.createdAt),
        '更新：' + fmtDateTime(S.doc.updatedAt),
        '紙張：' + page.size + ' · ' + (page.orientation === 'landscape' ? '橫向' : '直向'),
        '路徑：' + (S.path || '（未儲存）')
      ];
      S.els.sideInfo.textContent = '';
      lines.forEach(function (line) {
        el('div', {
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
        }, line, S.els.sideInfo).title = line;
      });
    }

    /* ---------- 最近文件 ---------- */
    function loadRecent() {
      var list = storageGet(STORAGE_RECENT, []);
      return Array.isArray(list) ? list.filter(function (r) {
        return r && typeof r.path === 'string';
      }) : [];
    }
    function pushRecent(path, title) {
      if (!path) return;
      var list = loadRecent().filter(function (r) { return r.path !== path; });
      list.unshift({ path: path, title: title || path.split('/').pop(), at: Date.now() });
      storageSet(STORAGE_RECENT, list.slice(0, RECENT_LIMIT));
      renderRecent();
    }
    function removeRecent(path) {
      storageSet(STORAGE_RECENT, loadRecent().filter(function (r) { return r.path !== path; }));
      renderRecent();
    }
    function renderRecent() {
      if (!S.els.recentList) return;
      var list = loadRecent();
      S.els.recentList.textContent = '';
      if (!list.length) {
        el('div', { color: THEME.muted, fontSize: '12px', lineHeight: '1.6' },
          '尚無最近文件。儲存或開啟 .kdoc 後會出現在這裡。', S.els.recentList);
        return;
      }
      list.forEach(function (entry) {
        var row = el('div', {
          display: 'flex', alignItems: 'center', gap: '6px', padding: '5px 7px',
          borderRadius: '7px', cursor: 'pointer'
        }, null, S.els.recentList);
        row.title = entry.path;
        el('span', { flex: '0 0 auto' }, '📝', row);
        var texts = el('div', { flex: '1 1 auto', minWidth: '0' }, null, row);
        el('div', {
          fontSize: '12.5px', fontWeight: '600', overflow: 'hidden',
          textOverflow: 'ellipsis', whiteSpace: 'nowrap'
        }, entry.title || entry.path, texts);
        el('div', {
          fontSize: '11px', color: THEME.muted, overflow: 'hidden',
          textOverflow: 'ellipsis', whiteSpace: 'nowrap'
        }, entry.path, texts);
        var del = mkBtn(row, '✕', '從最近文件移除', function (e) {
          e.stopPropagation();
          removeRecent(entry.path);
        }, { keepSelection: false, padding: '2px 5px', fontSize: '11px' });
        del.style.color = THEME.muted;
        row.addEventListener('mouseenter', function () { row.style.background = THEME.hover; });
        row.addEventListener('mouseleave', function () { row.style.background = 'transparent'; });
        row.addEventListener('click', function () { openPathWithGuard(entry.path); });
      });
    }

    /* ================================================================
       模型存取與選取範圍（unit = 一個可編輯文字單位）
       ================================================================ */

    function findBlock(id) {
      return S.doc.blocks.filter(function (b) { return b.id === id; })[0] || null;
    }
    function blockIndex(id) {
      for (var i = 0; i < S.doc.blocks.length; i++) {
        if (S.doc.blocks[i].id === id) return i;
      }
      return -1;
    }
    function activeBlock() {
      return findBlock(S.activeBlockId) || S.doc.blocks[0] || null;
    }

    /* 把文件攤平成可編輯單位清單（段落/標題/清單項目/表格儲存格…） */
    function allUnits() {
      var units = [];
      S.doc.blocks.forEach(function (block) {
        if (block.type === 'list') {
          (block.items || []).forEach(function (item) {
            units.push({
              blockId: block.id, itemId: item.id, cell: null, block: block, item: item,
              getRuns: function () { return item.runs; },
              setRuns: function (runs) { item.runs = mergeRuns(runs); }
            });
          });
        } else if (block.type === 'table') {
          (block.rows || []).forEach(function (row, r) {
            row.forEach(function (cell, c) {
              units.push({
                blockId: block.id, itemId: null, cell: { r: r, c: c },
                block: block, cellObj: cell,
                getRuns: function () { return cell.runs; },
                setRuns: function (runs) { cell.runs = mergeRuns(runs); }
              });
            });
          });
        } else if (BLOCK_META[block.type] && BLOCK_META[block.type].text) {
          units.push({
            blockId: block.id, itemId: null, cell: null, block: block,
            getRuns: function () { return block.runs; },
            setRuns: function (runs) { block.runs = mergeRuns(runs); }
          });
        }
      });
      return units;
    }
    function unitKey(u) {
      return u.blockId + '|' + (u.itemId || '') + '|' +
        (u.cell ? u.cell.r + ',' + u.cell.c : '');
    }
    function findUnit(desc) {
      if (!desc) return null;
      var key = unitKey(desc);
      var units = allUnits();
      for (var i = 0; i < units.length; i++) {
        if (unitKey(units[i]) === key) return units[i];
      }
      return null;
    }

    function editableElFor(blockId, itemId, cell) {
      var wrap = S.blockEls[blockId];
      if (!wrap) return null;
      var editables = wrap.querySelectorAll('[data-role="editable"]');
      for (var i = 0; i < editables.length; i++) {
        var d = editables[i].dataset;
        if ((d.itemId || null) !== (itemId || null)) continue;
        var cellMatch = cell
          ? (Number(d.cellR) === cell.r && Number(d.cellC) === cell.c)
          : (d.cellR === undefined || d.cellR === '');
        if (cellMatch) return editables[i];
      }
      return editables[0] || null;
    }

    function offsetWithin(rootEl, node, nodeOffset) {
      var count = 0;
      var found = false;
      function walk(current) {
        if (found) return;
        if (current === node) {
          if (current.nodeType === 3) count += nodeOffset;
          else {
            var kids = current.childNodes || [];
            for (var i = 0; i < Math.min(nodeOffset, kids.length); i++) {
              count += textLengthOf(kids[i]);
            }
          }
          found = true;
          return;
        }
        if (current.nodeType === 3) { count += (current.nodeValue || '').length; return; }
        if (current.nodeType === 1 && (current.tagName || '').toUpperCase() === 'BR') {
          count += 1;
          return;
        }
        var children = current.childNodes || [];
        for (var j = 0; j < children.length; j++) {
          walk(children[j]);
          if (found) return;
        }
      }
      function textLengthOf(n) {
        if (n.nodeType === 3) return (n.nodeValue || '').length;
        if (n.nodeType === 1 && (n.tagName || '').toUpperCase() === 'BR') return 1;
        var sum = 0;
        var kids = n.childNodes || [];
        for (var i = 0; i < kids.length; i++) sum += textLengthOf(kids[i]);
        return sum;
      }
      walk(rootEl);
      return count;
    }

    function positionAtOffset(rootEl, offset) {
      var remaining = offset;
      var result = null;
      function walk(node) {
        if (result) return;
        if (node.nodeType === 3) {
          var len = (node.nodeValue || '').length;
          if (remaining <= len) result = { node: node, offset: remaining };
          else remaining -= len;
          return;
        }
        if (node.nodeType === 1 && (node.tagName || '').toUpperCase() === 'BR') {
          if (remaining <= 0) {
            result = { node: node.parentNode, offset: indexInParent(node) };
          } else remaining -= 1;
          return;
        }
        var kids = node.childNodes || [];
        for (var i = 0; i < kids.length; i++) {
          walk(kids[i]);
          if (result) return;
        }
      }
      function indexInParent(node) {
        var parent = node.parentNode;
        if (!parent) return 0;
        var kids = parent.childNodes || [];
        for (var i = 0; i < kids.length; i++) if (kids[i] === node) return i;
        return kids.length;
      }
      walk(rootEl);
      if (!result) {
        result = { node: rootEl, offset: (rootEl.childNodes || []).length };
      }
      return result;
    }

    function setSelectionInEditable(elm, start, end) {
      if (!elm || typeof window === 'undefined' || !window.getSelection) return;
      try {
        elm.focus();
        var sel = window.getSelection();
        var range = document.createRange();
        var startPos = positionAtOffset(elm, start);
        var endPos = positionAtOffset(elm, end === undefined ? start : end);
        range.setStart(startPos.node, startPos.offset);
        range.setEnd(endPos.node, endPos.offset);
        sel.removeAllRanges();
        sel.addRange(range);
      } catch (e) { /* jsdom 或特殊情況忽略 */ }
    }

    function focusUnit(blockId, itemId, cell, offset, endOffset) {
      var elm = editableElFor(blockId, itemId, cell);
      if (!elm) {
        var wrap = S.blockEls[blockId];
        if (wrap && wrap.scrollIntoView) {
          try { wrap.scrollIntoView({ block: 'center' }); } catch (e) { wrap.scrollIntoView(); }
        }
        return null;
      }
      setSelectionInEditable(elm, offset || 0, endOffset);
      S.activeBlockId = blockId;
      S.activeItemId = itemId || null;
      S.activeCell = cell ? { blockId: blockId, r: cell.r, c: cell.c } : null;
      updateActiveWrapper();
      return elm;
    }

    function focusFirstBlock() {
      var units = allUnits();
      if (units.length) {
        focusUnit(units[0].blockId, units[0].itemId, units[0].cell, 0);
      }
    }

    function editableAncestor(node) {
      var current = node && node.nodeType === 3 ? node.parentNode : node;
      while (current && current !== blocksEl) {
        if (current.dataset && current.dataset.role === 'editable') return current;
        current = current.parentNode;
      }
      return null;
    }

    function unitDescFromEditable(elm) {
      var d = elm.dataset;
      return {
        blockId: d.blockId,
        itemId: d.itemId || null,
        cell: (d.cellR !== undefined && d.cellR !== '')
          ? { r: Number(d.cellR), c: Number(d.cellC) } : null
      };
    }

    /* 目前選取資訊：起訖單位與字元位移（已依文件順序正規化） */
    function getSelectionInfo() {
      if (typeof window === 'undefined' || !window.getSelection) return null;
      var sel;
      try { sel = window.getSelection(); } catch (e) { return null; }
      if (!sel || !sel.rangeCount || !sel.anchorNode) return null;
      var anchorEl = editableAncestor(sel.anchorNode);
      var focusEl = editableAncestor(sel.focusNode);
      if (!anchorEl || !focusEl) return null;
      var aDesc = unitDescFromEditable(anchorEl);
      var fDesc = unitDescFromEditable(focusEl);
      var aOff = offsetWithin(anchorEl, sel.anchorNode, sel.anchorOffset);
      var fOff = offsetWithin(focusEl, sel.focusNode, sel.focusOffset);
      var units = allUnits();
      var aIdx = -1, fIdx = -1;
      units.forEach(function (u, i) {
        if (unitKey(u) === unitKey(aDesc)) aIdx = i;
        if (unitKey(u) === unitKey(fDesc)) fIdx = i;
      });
      if (aIdx === -1 || fIdx === -1) return null;
      var startUnit, endUnit, startOffset, endOffset, startIdx, endIdx;
      if (aIdx < fIdx || (aIdx === fIdx && aOff <= fOff)) {
        startUnit = aDesc; endUnit = fDesc;
        startOffset = aOff; endOffset = fOff;
        startIdx = aIdx; endIdx = fIdx;
      } else {
        startUnit = fDesc; endUnit = aDesc;
        startOffset = fOff; endOffset = aOff;
        startIdx = fIdx; endIdx = aIdx;
      }
      return {
        startUnit: startUnit, endUnit: endUnit,
        startOffset: startOffset, endOffset: endOffset,
        startIdx: startIdx, endIdx: endIdx,
        collapsed: startIdx === endIdx && startOffset === endOffset,
        units: units
      };
    }

    function rememberSelection() {
      var info = getSelectionInfo();
      if (info) {
        S.lastSelection = {
          startUnit: info.startUnit, endUnit: info.endUnit,
          startOffset: info.startOffset, endOffset: info.endOffset
        };
      }
      return info;
    }

    function restoreSelectionFocus() {
      var last = S.lastSelection;
      if (!last) return;
      var elm = editableElFor(last.startUnit.blockId, last.startUnit.itemId, last.startUnit.cell);
      if (!elm) return;
      if (unitKey(last.startUnit) === unitKey(last.endUnit)) {
        setSelectionInEditable(elm, last.startOffset, last.endOffset);
      } else {
        var endElm = editableElFor(last.endUnit.blockId, last.endUnit.itemId, last.endUnit.cell);
        try {
          elm.focus();
          var sel = window.getSelection();
          var range = document.createRange();
          var sp = positionAtOffset(elm, last.startOffset);
          var ep = positionAtOffset(endElm || elm, last.endOffset);
          range.setStart(sp.node, sp.offset);
          range.setEnd(ep.node, ep.offset);
          sel.removeAllRanges();
          sel.addRange(range);
        } catch (e) { setSelectionInEditable(elm, last.startOffset); }
      }
    }

    function selectedBlockIds() {
      var info = getSelectionInfo() || (S.lastSelection ? {
        startUnit: S.lastSelection.startUnit, endUnit: S.lastSelection.endUnit
      } : null);
      if (!info) return S.activeBlockId ? [S.activeBlockId] : [];
      var units = allUnits();
      var startIdx = -1, endIdx = -1;
      units.forEach(function (u, i) {
        if (unitKey(u) === unitKey(info.startUnit)) startIdx = i;
        if (unitKey(u) === unitKey(info.endUnit)) endIdx = i;
      });
      if (startIdx === -1) return S.activeBlockId ? [S.activeBlockId] : [];
      if (endIdx === -1) endIdx = startIdx;
      var ids = [];
      for (var i = Math.min(startIdx, endIdx); i <= Math.max(startIdx, endIdx); i++) {
        if (ids.indexOf(units[i].blockId) === -1) ids.push(units[i].blockId);
      }
      return ids.length ? ids : (S.activeBlockId ? [S.activeBlockId] : []);
    }

    /* 對選取範圍內每個單位套用 runs 轉換；fn(runs, start, end, unit) -> 新 runs */
    function applyToSelection(fn, label, opts) {
      opts = opts || {};
      flushCommit();
      var info = getSelectionInfo();
      if (!info) {
        notify('沒有選取範圍', '請先把游標放進文件，或選取要格式化的文字。');
        return false;
      }
      var affectedBlocks = [];
      for (var i = info.startIdx; i <= info.endIdx; i++) {
        var unit = info.units[i];
        var text = runsText(unit.getRuns());
        var start = i === info.startIdx ? info.startOffset : 0;
        var end = i === info.endIdx ? info.endOffset : text.length;
        if (start > end) { var tmp = start; start = end; end = tmp; }
        var newRuns = fn(clone(unit.getRuns()), start, end, unit);
        if (newRuns) unit.setRuns(newRuns);
        if (affectedBlocks.indexOf(unit.blockId) === -1) affectedBlocks.push(unit.blockId);
      }
      affectedBlocks.forEach(function (id) { rerenderBlock(id); });
      markDirty();
      if (opts.commit !== false) commitNow(label || '格式化');
      if (opts.restore !== false) {
        S.lastSelection = {
          startUnit: info.startUnit, endUnit: info.endUnit,
          startOffset: info.startOffset,
          endOffset: opts.newEndOffset !== undefined ? opts.newEndOffset : info.endOffset
        };
        restoreSelectionFocus();
      }
      updateToolbarState();
      updateStatus();
      return true;
    }

    /* ================================================================
       區塊渲染
       ================================================================ */

    function runsInnerHTML(runs) {
      var html = runsToHTML(runs);
      if (/\n$/.test(runsText(runs))) html += '<br>';
      return html;
    }

    function makeEditable(block, runs, styles, opts) {
      opts = opts || {};
      var wrap = el('div', { position: 'relative', flex: opts.flex || '', minWidth: '0' });
      var editable = el('div', Object.assign({
        outline: 'none', minHeight: '1.4em', wordBreak: 'break-word',
        whiteSpace: opts.preWrap ? 'pre-wrap' : 'normal', caretColor: THEME.accent
      }, styles || {}), null, wrap);
      editable.contentEditable = S.readOnly ? 'false' : 'true';
      editable.spellcheck = S.spellcheck;
      editable.dataset.role = 'editable';
      editable.dataset.blockId = block.id;
      if (opts.itemId) editable.dataset.itemId = opts.itemId;
      if (opts.cell) {
        editable.dataset.cellR = String(opts.cell.r);
        editable.dataset.cellC = String(opts.cell.c);
      }
      editable.innerHTML = runsInnerHTML(runs);
      var placeholder = el('div', {
        position: 'absolute', left: (styles && styles.paddingLeft) || '0',
        top: (styles && styles.paddingTop) || '0', color: '#a7aeb9',
        pointerEvents: 'none', display: 'none', fontStyle: 'italic',
        fontSize: (styles && styles.fontSize) || 'inherit', lineHeight: 'inherit',
        whiteSpace: 'nowrap', overflow: 'hidden', maxWidth: '100%'
      }, opts.placeholder || '', wrap);
      placeholder.dataset.role = 'placeholder';
      editable._placeholderEl = placeholder;
      editable._placeholderText = opts.placeholder || '';
      updatePlaceholder(editable);
      return { wrap: wrap, editable: editable };
    }

    function updatePlaceholder(editable) {
      if (!editable || !editable._placeholderEl) return;
      var empty = !(editable.textContent || '').replace(/\n/g, '').trim() &&
        editable.querySelectorAll('br').length <= 1;
      var isActive = S.activeBlockId === editable.dataset.blockId;
      editable._placeholderEl.style.display =
        empty && editable._placeholderText && (isActive || !S.activeBlockId) ? 'block' : 'none';
    }
    function refreshPlaceholders() {
      blocksEl.querySelectorAll('[data-role="editable"]').forEach(updatePlaceholder);
    }

    function baseTextStyle(block) {
      return {
        fontSize: '12pt', lineHeight: '1.75', color: THEME.paperText,
        textAlign: block.align || 'left', padding: '2px 4px', borderRadius: '4px'
      };
    }

    function renderTextBlock(block, content) {
      var style = baseTextStyle(block);
      var placeholder = (BLOCK_META[block.type] || {}).placeholder || '';
      if (block.type === 'heading') {
        var lv = clamp(block.level || 1, 1, 6);
        style.fontSize = HEADING_SIZES[lv] + 'px';
        style.fontWeight = '700';
        style.lineHeight = '1.35';
        style.color = '#141c28';
        style.padding = (lv <= 2 ? '10px' : '7px') + ' 4px 3px';
        if (lv === 1) style.borderBottom = '2px solid #e2e5ea';
        if (lv === 2) style.borderBottom = '1px solid #eceef2';
        placeholder = '標題 ' + lv;
      } else if (block.type === 'quote') {
        style.borderLeft = '4px solid #c9ced6';
        style.paddingLeft = '16px';
        style.color = '#454c59';
        style.fontStyle = 'italic';
        style.margin = '6px 0';
      } else if (block.type === 'paragraph') {
        style.margin = '3px 0';
      }
      var made = makeEditable(block, block.runs, style, { placeholder: placeholder });
      content.appendChild(made.wrap);
      return made.editable;
    }

    function renderCalloutBlock(block, content) {
      var kind = CALLOUT_KINDS[block.calloutKind] || CALLOUT_KINDS.info;
      var box = el('div', {
        display: 'flex', gap: '10px', background: kind.bg,
        borderLeft: '4px solid ' + kind.border, borderRadius: '8px',
        padding: '11px 14px', margin: '8px 0', alignItems: 'flex-start'
      }, null, content);
      var iconBtn = mkBtn(box, kind.icon, kind.label + '（點選切換類型）', function () {
        var keys = Object.keys(CALLOUT_KINDS);
        var idx = keys.indexOf(block.calloutKind || 'info');
        block.calloutKind = keys[(idx + 1) % keys.length];
        rerenderBlock(block.id);
        markDirty();
        commitNow('切換提示框類型');
      }, { keepSelection: false, fontSize: '17px', padding: '1px 4px' });
      iconBtn.dataset.action = 'callout-icon';
      var style = baseTextStyle(block);
      style.color = kind.fg;
      style.padding = '1px 2px';
      var made = makeEditable(block, block.runs, style, {
        placeholder: kind.label + '內容…', flex: '1 1 auto'
      });
      box.appendChild(made.wrap);
      return made.editable;
    }

    function codeLineNumbers(text) {
      var count = Math.max(1, String(text || '').split('\n').length);
      var lines = [];
      for (var i = 1; i <= count; i++) lines.push(String(i));
      return lines.join('\n');
    }

    function renderCodeBlock(block, content) {
      var box = el('div', {
        background: '#f4f5f7', border: '1px solid #e2e5ea', borderRadius: '9px',
        margin: '8px 0', overflow: 'hidden'
      }, null, content);
      var head = el('div', {
        display: 'flex', alignItems: 'center', gap: '8px', padding: '5px 10px',
        background: '#eceef2', borderBottom: '1px solid #e2e5ea', fontSize: '12px',
        color: '#5b6472'
      }, null, box);
      el('span', { fontFamily: 'Consolas,monospace' }, '</>', head);
      var langSelect = el('select', {
        border: '1px solid #d5d9e0', borderRadius: '5px', background: '#fff',
        fontSize: '12px', padding: '2px 5px', fontFamily: 'inherit', cursor: 'pointer'
      }, null, head);
      CODE_LANGS.forEach(function (lang) {
        var opt = document.createElement('option');
        opt.value = lang;
        opt.textContent = lang;
        if (lang === (block.lang || '純文字')) opt.selected = true;
        langSelect.appendChild(opt);
      });
      langSelect.addEventListener('change', function () {
        block.lang = langSelect.value;
        markDirty();
        commitNow('程式碼語言');
      });
      el('div', { flex: '1 1 auto' }, null, head);
      var copyBtn = mkBtn(head, '📋 複製', '複製程式碼', function () {
        copyTextToClipboard(runsText(block.runs), '程式碼已複製');
      }, { keepSelection: false, fontSize: '12px', padding: '3px 8px' });
      copyBtn.dataset.action = 'code-copy';
      var bodyRow = el('div', { display: 'flex', alignItems: 'stretch' }, null, box);
      var gutter = el('div', {
        padding: '11px 8px 11px 12px', textAlign: 'right', color: '#a7aeb9',
        fontFamily: 'Consolas,"Courier New",monospace', fontSize: '13px',
        lineHeight: '1.6', whiteSpace: 'pre', userSelect: 'none',
        borderRight: '1px solid #e2e5ea', minWidth: '30px', boxSizing: 'border-box'
      }, codeLineNumbers(runsText(block.runs)), bodyRow);
      gutter.dataset.role = 'code-gutter';
      var style = {
        fontFamily: 'Consolas,"Courier New",monospace', fontSize: '13px',
        lineHeight: '1.6', color: '#24292f', padding: '11px 14px',
        textAlign: 'left', tabSize: '2'
      };
      var made = makeEditable(block, block.runs, style, {
        placeholder: '// 在此輸入程式碼', flex: '1 1 auto', preWrap: true
      });
      bodyRow.appendChild(made.wrap);
      return made.editable;
    }

    function listMarker(block, item, counters) {
      if (block.listKind === 'checklist') return null;
      if (block.listKind === 'ordered') {
        counters[item.indent] = (counters[item.indent] || 0) + 1;
        Object.keys(counters).forEach(function (k) {
          if (Number(k) > item.indent) delete counters[k];
        });
        return counters[item.indent] + '.';
      }
      return ['•', '◦', '▪', '–', '·', '•'][clamp(item.indent, 0, 5)];
    }

    function renderListBlock(block, content) {
      var listWrap = el('div', { margin: '4px 0' }, null, content);
      var counters = {};
      (block.items || []).forEach(function (item) {
        var row = el('div', {
          display: 'flex', alignItems: 'flex-start', gap: '8px',
          marginLeft: (item.indent * 26) + 'px', padding: '1px 0'
        }, null, listWrap);
        row.dataset.itemRow = item.id;
        if (block.listKind === 'checklist') {
          var cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = !!item.checked;
          cb.disabled = S.readOnly;
          cb.dataset.action = 'check-item';
          cb.dataset.blockId = block.id;
          cb.dataset.itemId = item.id;
          css(cb, { marginTop: '7px', width: '16px', height: '16px', cursor: 'pointer', flex: '0 0 auto' });
          row.appendChild(cb);
        } else {
          el('span', {
            minWidth: '24px', textAlign: block.listKind === 'ordered' ? 'right' : 'center',
            color: '#454c59', fontSize: '12pt', lineHeight: '1.75', flex: '0 0 auto',
            userSelect: 'none', paddingTop: '2px'
          }, listMarker(block, item, counters), row);
        }
        var style = baseTextStyle(block);
        style.padding = '2px 4px';
        if (block.listKind === 'checklist' && item.checked) {
          style.color = '#9aa3b2';
          style.textDecoration = 'line-through';
        }
        var made = makeEditable(block, item.runs, style, {
          placeholder: '清單項目', flex: '1 1 auto', itemId: item.id
        });
        row.appendChild(made.wrap);
      });
      if (block.listKind === 'checklist' && (block.items || []).length) {
        var done = block.items.filter(function (it) { return it.checked; }).length;
        el('div', {
          fontSize: '11.5px', color: '#9aa3b2', margin: '3px 0 2px 32px'
        }, '已完成 ' + done + ' / ' + block.items.length, listWrap);
      }
    }

    function renderTableBlock(block, content) {
      var wrap = el('div', { margin: '10px 0', position: 'relative' }, null, content);
      var bar = el('div', {
        display: 'none', alignItems: 'center', gap: '2px', flexWrap: 'wrap',
        background: '#eceef2', border: '1px solid #d5d9e0', borderRadius: '8px',
        padding: '4px 7px', marginBottom: '6px', fontSize: '12px'
      }, null, wrap);
      bar.dataset.role = 'table-bar';
      el('span', { fontWeight: '700', color: '#454c59', marginRight: '4px' }, '▦ 表格', bar);
      [
        ['＋列', 'add-row', '在下方新增一列'],
        ['−列', 'del-row', '刪除目前列'],
        ['＋欄', 'add-col', '在右方新增一欄'],
        ['−欄', 'del-col', '刪除目前欄'],
        ['標題列', 'toggle-header', '切換第一列為標題列'],
        ['靠左', 'cell-left', '儲存格靠左'],
        ['置中', 'cell-center', '儲存格置中'],
        ['靠右', 'cell-right', '儲存格靠右'],
        ['刪除表格', 'del-table', '刪除整個表格']
      ].forEach(function (spec) {
        var b = mkBtn(bar, spec[0], spec[2], function () {
          tableAction(block, spec[1]);
        }, { keepSelection: false, fontSize: '12px', padding: '3px 8px' });
        b.dataset.action = 'table-' + spec[1];
        if (spec[1] === 'del-table') b.style.color = THEME.danger;
        if (spec[1] === 'toggle-header' && block.headerRow) b._setActive(true);
      });
      var table = el('table', {
        borderCollapse: 'collapse', width: '100%', tableLayout: 'fixed',
        fontSize: '11.5pt', lineHeight: '1.6'
      }, null, wrap);
      var colCount = block.rows.length && block.rows[0] ? block.rows[0].length : 0;
      if (block.colWidths && block.colWidths.length === colCount) {
        var colgroup = document.createElement('colgroup');
        block.colWidths.forEach(function (w) {
          var col = document.createElement('col');
          col.style.width = w + '%';
          colgroup.appendChild(col);
        });
        table.appendChild(colgroup);
      }
      (block.rows || []).forEach(function (row, r) {
        var tr = document.createElement('tr');
        row.forEach(function (cell, c) {
          var isHeader = (block.headerRow && r === 0) || cell.header;
          var td = el(isHeader ? 'th' : 'td', {
            border: '1px solid #c9ced6', padding: '7px 10px', verticalAlign: 'top',
            textAlign: cell.align || 'left', background: isHeader ? '#f0f2f5' : '#fff',
            fontWeight: isHeader ? '700' : '400', position: 'relative',
            outline: 'none', wordBreak: 'break-word', minHeight: '1.5em'
          }, null, tr);
          td.contentEditable = S.readOnly ? 'false' : 'true';
          td.spellcheck = S.spellcheck;
          td.dataset.role = 'editable';
          td.dataset.blockId = block.id;
          td.dataset.cellR = String(r);
          td.dataset.cellC = String(c);
          td.innerHTML = runsInnerHTML(cell.runs);
          if (r === 0 && c < colCount - 1 && !S.readOnly) {
            var handle = el('div', {
              position: 'absolute', right: '-4px', top: '0', bottom: '0', width: '8px',
              cursor: 'col-resize', zIndex: '5'
            }, null, td);
            handle.dataset.action = 'col-resize';
            handle.dataset.colIndex = String(c);
            handle.contentEditable = 'false';
            handle.addEventListener('mousedown', function (e) {
              startColumnResize(e, block, c, table);
            });
          }
        });
        table.appendChild(tr);
      });
      return wrap;
    }

    function startColumnResize(e, block, colIndex, table) {
      e.preventDefault();
      e.stopPropagation();
      var colCount = block.rows[0].length;
      if (!block.colWidths || block.colWidths.length !== colCount) {
        block.colWidths = [];
        for (var i = 0; i < colCount; i++) block.colWidths.push(100 / colCount);
      }
      var startX = e.clientX;
      var tableWidth = table.getBoundingClientRect().width || 600;
      var startWidths = block.colWidths.slice();
      function onMove(ev) {
        var deltaPct = ((ev.clientX - startX) / tableWidth) * 100 / S.zoom;
        var left = clamp(startWidths[colIndex] + deltaPct, 6, 90);
        var right = clamp(startWidths[colIndex] + startWidths[colIndex + 1] - left, 6, 90);
        block.colWidths[colIndex] = left;
        block.colWidths[colIndex + 1] = right;
        var cols = table.querySelectorAll('col');
        if (cols[colIndex]) cols[colIndex].style.width = left + '%';
        if (cols[colIndex + 1]) cols[colIndex + 1].style.width = right + '%';
      }
      function onUp() {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        markDirty();
        commitNow('調整欄寬');
      }
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    }

    function renderImageBlock(block, content) {
      var figure = el('figure', {
        margin: '12px 0', textAlign: block.align || 'center', position: 'relative'
      }, null, content);
      figure.dataset.role = 'image-figure';
      var bar = el('div', {
        display: 'none', alignItems: 'center', gap: '4px', flexWrap: 'wrap',
        justifyContent: 'center', background: '#eceef2', border: '1px solid #d5d9e0',
        borderRadius: '8px', padding: '5px 9px', marginBottom: '7px', fontSize: '12px',
        textAlign: 'left'
      }, null, figure);
      bar.dataset.role = 'image-bar';
      el('span', { fontWeight: '700', color: '#454c59' }, '🖼 圖片寬度', bar);
      var range = document.createElement('input');
      range.type = 'range';
      range.min = '10';
      range.max = '100';
      range.value = String(block.widthPct || 80);
      range.style.width = '130px';
      bar.appendChild(range);
      var pctLabel = el('span', { minWidth: '40px', color: '#5b6472' },
        (block.widthPct || 80) + '%', bar);
      range.addEventListener('input', function () {
        block.widthPct = Number(range.value);
        pctLabel.textContent = range.value + '%';
        var img = figure.querySelector('img,[data-role="emoji-image"]');
        if (img) img.style.width = range.value + '%';
        markDirty();
      });
      range.addEventListener('change', function () { commitNow('調整圖片寬度'); });
      ['left', 'center', 'right'].forEach(function (align) {
        var labels = { left: '靠左', center: '置中', right: '靠右' };
        var b = mkBtn(bar, labels[align], '圖片' + labels[align], function () {
          block.align = align;
          rerenderBlock(block.id);
          markDirty();
          commitNow('圖片對齊');
          showBlockBar(block.id, 'image-bar');
        }, { keepSelection: false, fontSize: '12px', padding: '3px 8px' });
        if ((block.align || 'center') === align) b._setActive(true);
      });
      mkBtn(bar, '更換圖片', '更換圖片來源', function () { imageDialog(false, block); },
        { keepSelection: false, fontSize: '12px', padding: '3px 8px' });
      var delBtn = mkBtn(bar, '刪除', '刪除圖片區塊', function () {
        deleteBlockById(block.id, true);
      }, { keepSelection: false, fontSize: '12px', padding: '3px 8px' });
      delBtn.style.color = THEME.danger;

      if (block.src && block.src.indexOf('emoji:') === 0) {
        var emojiBox = el('div', {
          display: 'inline-block', width: (block.widthPct || 80) + '%',
          border: '2px dashed #c9ced6', borderRadius: '12px', background: '#fafbfc',
          padding: '26px 0', fontSize: '76px', lineHeight: '1.2', textAlign: 'center',
          cursor: 'pointer', boxSizing: 'border-box'
        }, block.src.slice(6), figure);
        emojiBox.dataset.role = 'emoji-image';
        emojiBox.title = '表情圖片（點選顯示工具列）';
      } else if (block.src) {
        var img = document.createElement('img');
        img.src = block.src;
        img.alt = block.alt || '';
        css(img, {
          width: (block.widthPct || 80) + '%', maxWidth: '100%', borderRadius: '8px',
          display: 'inline-block', cursor: 'pointer'
        });
        img.dataset.role = 'doc-image';
        img.addEventListener('error', function () {
          var fallback = el('div', {
            display: 'inline-block', width: (block.widthPct || 80) + '%',
            border: '2px dashed #ef9a9a', borderRadius: '12px', background: '#fff5f5',
            padding: '24px 14px', color: '#b71c1c', fontSize: '13px',
            boxSizing: 'border-box', textAlign: 'center'
          }, '⚠️ 圖片載入失敗：' + block.src, figure);
          fallback.dataset.role = 'emoji-image';
          if (img.parentNode) img.parentNode.removeChild(img);
          figure.insertBefore(fallback, captionInput);
        });
        figure.appendChild(img);
      } else {
        var emptyBox = el('div', {
          display: 'inline-block', width: '70%', border: '2px dashed #c9ced6',
          borderRadius: '12px', background: '#fafbfc', padding: '28px 0',
          color: '#9aa3b2', cursor: 'pointer', boxSizing: 'border-box'
        }, '🖼 點選加入圖片', figure);
        emptyBox.dataset.role = 'emoji-image';
        emptyBox.addEventListener('click', function () { imageDialog(false, block); });
      }
      var captionInput = el('input', {
        display: 'block', width: '100%', border: 'none', background: 'transparent',
        textAlign: 'center', color: '#5b6472', fontSize: '12.5px', fontFamily: 'inherit',
        padding: '6px 4px 2px', outline: 'none', boxSizing: 'border-box'
      }, null, figure);
      captionInput.type = 'text';
      captionInput.placeholder = '圖片說明（選填）';
      captionInput.value = block.caption || '';
      captionInput.readOnly = S.readOnly;
      captionInput.dataset.role = 'image-caption';
      captionInput.dataset.blockId = block.id;
      captionInput.addEventListener('input', function () {
        block.caption = captionInput.value;
        markDirty();
        scheduleCommit();
      });
      captionInput.addEventListener('focus', function () {
        S.activeBlockId = block.id;
        showBlockBar(block.id, 'image-bar');
        updateActiveWrapper();
      });
      return figure;
    }

    function renderDividerBlock(block, content) {
      var wrap = el('div', { padding: '12px 4px', cursor: 'pointer' }, null, content);
      wrap.dataset.role = 'divider';
      wrap.title = '分隔線（點選後可用區塊選單操作）';
      el('div', { borderTop: '1.5px solid #c9ced6' }, null, wrap);
    }

    function renderPagebreakBlock(block, content) {
      var wrap = el('div', {
        margin: '16px 0', cursor: 'pointer', position: 'relative',
        borderTop: '2px dashed #90caf9', textAlign: 'center'
      }, null, content);
      wrap.dataset.role = 'pagebreak';
      wrap.title = '分頁符';
      el('span', {
        position: 'relative', top: '-10px', background: THEME.paper,
        padding: '1px 12px', color: THEME.accent, fontSize: '11.5px'
      }, '⤵ 分頁符', wrap);
    }

    function renderBlock(block, index) {
      var wrapper = el('div', {
        position: 'relative', borderRadius: '6px', padding: '1px 2px',
        marginLeft: ((block.indent || 0) * 26) + 'px'
      });
      wrapper.dataset.blockId = block.id;
      wrapper.dataset.role = 'block';
      var handle = el('div', {
        position: 'absolute', left: '-44px', top: '3px', width: '42px',
        display: 'flex', gap: '1px', opacity: '0', transition: 'opacity .12s',
        zIndex: '6'
      }, null, wrapper);
      handle.dataset.role = 'block-handle';
      var plusBtn = mkBtn(handle, '＋', '在此區塊下方插入', function (e, b) {
        insertMenu(b, block.id);
      }, { keepSelection: false, padding: '2px 4px', fontSize: '13px', minWidth: '20px' });
      plusBtn.style.color = '#9aa3b2';
      var gripBtn = mkBtn(handle, '⠿', '區塊選單（可拖曳排序）', function (e, b) {
        blockMenu(b, block.id);
      }, { keepSelection: false, padding: '2px 3px', fontSize: '13px', minWidth: '20px' });
      gripBtn.style.color = '#9aa3b2';
      gripBtn.style.cursor = 'grab';
      gripBtn.draggable = !S.readOnly;
      gripBtn.dataset.action = 'block-grip';
      gripBtn.dataset.blockId = block.id;
      gripBtn.addEventListener('dragstart', function (e) {
        S.dragBlockId = block.id;
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          try { e.dataTransfer.setData('text/plain', block.id); } catch (err) {}
        }
      });
      gripBtn.addEventListener('dragend', function () {
        S.dragBlockId = null;
        clearDropIndicators();
      });

      var content = el('div', { position: 'relative' }, null, wrapper);
      content.dataset.role = 'block-content';
      switch (block.type) {
        case 'callout': renderCalloutBlock(block, content); break;
        case 'code': renderCodeBlock(block, content); break;
        case 'list': renderListBlock(block, content); break;
        case 'table': renderTableBlock(block, content); break;
        case 'image': renderImageBlock(block, content); break;
        case 'divider': renderDividerBlock(block, content); break;
        case 'pagebreak': renderPagebreakBlock(block, content); break;
        default: renderTextBlock(block, content); break;
      }
      S.blockEls[block.id] = wrapper;
      return wrapper;
    }

    function rerenderBlock(blockId) {
      var block = findBlock(blockId);
      var old = S.blockEls[blockId];
      if (!block || !old || !old.parentNode) { renderAll(); return; }
      var fresh = renderBlock(block, blockIndex(blockId));
      old.parentNode.replaceChild(fresh, old);
      updateActiveWrapper();
      refreshPlaceholders();
      scheduleGuides();
    }

    function renderAll() {
      var scrollTop = scrollWrap.scrollTop;
      blocksEl.textContent = '';
      S.blockEls = {};
      S.doc.blocks.forEach(function (block, i) {
        blocksEl.appendChild(renderBlock(block, i));
      });
      applyPageSetup();
      updateTOC();
      updateStatus();
      updateToolbarState();
      renderRecent();
      syncSidebarInfo();
      scrollWrap.scrollTop = scrollTop;
      scheduleGuides();
    }

    function updateActiveWrapper() {
      Object.keys(S.blockEls).forEach(function (id) {
        var wrap = S.blockEls[id];
        var handle = wrap.querySelector('[data-role="block-handle"]');
        if (id === S.activeBlockId) {
          wrap.style.background = 'rgba(21,101,192,.035)';
          if (handle) handle.style.opacity = '1';
        } else {
          wrap.style.background = 'transparent';
          if (handle && !wrap._hover) handle.style.opacity = '0';
        }
      });
      refreshPlaceholders();
    }

    function showBlockBar(blockId, role) {
      blocksEl.querySelectorAll('[data-role="table-bar"],[data-role="image-bar"]')
        .forEach(function (bar) { bar.style.display = 'none'; });
      var wrap = S.blockEls[blockId];
      if (!wrap) return;
      var bar = wrap.querySelector('[data-role="' + role + '"]');
      if (bar) bar.style.display = 'flex';
    }
    function hideBlockBars() {
      blocksEl.querySelectorAll('[data-role="table-bar"],[data-role="image-bar"]')
        .forEach(function (bar) { bar.style.display = 'none'; });
    }

    function clearDropIndicators() {
      Object.keys(S.blockEls).forEach(function (id) {
        S.blockEls[id].style.boxShadow = '';
      });
    }

    /* ================================================================
       結構操作（優先嘗試 docOps，驗證失敗自動回復並自行操作）
       ================================================================ */

    function afterStructural(focusDesc, label) {
      renderAll();
      markDirty();
      commitNow(label || '編輯區塊');
      if (focusDesc) {
        focusUnit(focusDesc.blockId, focusDesc.itemId || null,
          focusDesc.cell || null, focusDesc.offset || 0);
        var wrap = S.blockEls[focusDesc.blockId];
        if (wrap && wrap.scrollIntoView) {
          try { wrap.scrollIntoView({ block: 'nearest' }); } catch (e) {}
        }
      }
      updateToolbarState();
    }

    function insertBlockAt(index, block, focusDesc, label) {
      flushCommit();
      index = clamp(index, 0, S.doc.blocks.length);
      var expectedLength = S.doc.blocks.length + 1;
      var usedOps = docOpsTry(S.doc,
        ['insertBlock', 'addBlock', 'insert'],
        [[S.doc, index, clone(block)], [S.doc, clone(block), index]],
        function (doc) {
          return doc.blocks.length === expectedLength &&
            doc.blocks[index] && doc.blocks[index].id === block.id;
        });
      if (!usedOps) S.doc.blocks.splice(index, 0, block);
      S.activeBlockId = block.id;
      afterStructural(focusDesc || { blockId: block.id, offset: 0 }, label || '插入區塊');
      return block;
    }

    function insertBlockAfter(afterId, block, focusDesc, label) {
      var idx = afterId ? blockIndex(afterId) : S.doc.blocks.length - 1;
      return insertBlockAt(idx + 1, block, focusDesc, label);
    }

    function deleteBlockById(blockId, focusPrev) {
      flushCommit();
      var idx = blockIndex(blockId);
      if (idx === -1) return false;
      if (S.doc.blocks.length <= 1) {
        var replacement = emptyBlock('paragraph');
        S.doc.blocks = [replacement];
        S.activeBlockId = replacement.id;
        afterStructural({ blockId: replacement.id, offset: 0 }, '刪除區塊');
        return true;
      }
      var expectedLength = S.doc.blocks.length - 1;
      var usedOps = docOpsTry(S.doc,
        ['deleteBlock', 'removeBlock', 'delete'],
        [[S.doc, blockId], [S.doc, idx]],
        function (doc) {
          return doc.blocks.length === expectedLength &&
            !doc.blocks.some(function (b) { return b.id === blockId; });
        });
      if (!usedOps) S.doc.blocks.splice(idx, 1);
      var target = S.doc.blocks[clamp(focusPrev ? idx - 1 : idx, 0, S.doc.blocks.length - 1)];
      S.activeBlockId = target.id;
      var units = allUnits().filter(function (u) { return u.blockId === target.id; });
      var focusDesc = units.length
        ? { blockId: target.id, itemId: units[0].itemId, cell: units[0].cell, offset: 0 }
        : { blockId: target.id, offset: 0 };
      afterStructural(focusDesc, '刪除區塊');
      return true;
    }

    function moveBlockById(blockId, toIndex) {
      flushCommit();
      var from = blockIndex(blockId);
      if (from === -1) return false;
      toIndex = clamp(toIndex, 0, S.doc.blocks.length - 1);
      if (from === toIndex) return false;
      var usedOps = docOpsTry(S.doc,
        ['moveBlock', 'move'],
        [[S.doc, from, toIndex], [S.doc, blockId, toIndex]],
        function (doc) {
          return doc.blocks[toIndex] && doc.blocks[toIndex].id === blockId;
        });
      if (!usedOps) {
        var moved = S.doc.blocks.splice(from, 1)[0];
        S.doc.blocks.splice(toIndex, 0, moved);
      }
      S.activeBlockId = blockId;
      var units = allUnits().filter(function (u) { return u.blockId === blockId; });
      afterStructural(units.length
        ? { blockId: blockId, itemId: units[0].itemId, cell: units[0].cell, offset: 0 }
        : { blockId: blockId, offset: 0 }, '移動區塊');
      return true;
    }

    function duplicateBlockById(blockId) {
      var idx = blockIndex(blockId);
      if (idx === -1) return null;
      var copy = clone(S.doc.blocks[idx]);
      copy.id = uid('b');
      if (copy.type === 'list') {
        copy.items.forEach(function (it) { it.id = uid('li'); });
      }
      return insertBlockAt(idx + 1, normalizeBlock(copy), { blockId: copy.id, offset: 0 }, '複製區塊');
    }

    /* ---------- 區塊類型轉換 ---------- */

    function blockJoinedRuns(block) {
      if (BLOCK_META[block.type] && BLOCK_META[block.type].text) return clone(block.runs || []);
      if (block.type === 'list') {
        var runs = [];
        (block.items || []).forEach(function (item, i) {
          if (i > 0) runs.push({ text: '\n' });
          runs = runs.concat(clone(item.runs));
        });
        return mergeRuns(runs);
      }
      if (block.type === 'table') {
        return [{ text: blockPlainText(block) }];
      }
      if (block.type === 'image') {
        return block.caption ? [{ text: block.caption }] : [];
      }
      return [];
    }

    function runsToItems(runs) {
      var text = runsText(runs);
      var lines = text.split('\n');
      var items = [];
      var offset = 0;
      lines.forEach(function (line) {
        items.push({
          id: uid('li'),
          runs: sliceRuns(runs, offset, offset + line.length),
          checked: false, indent: 0
        });
        offset += line.length + 1;
      });
      if (!items.length) items.push({ id: uid('li'), runs: [], checked: false, indent: 0 });
      return items;
    }

    /* target: 'paragraph' | 'heading:2' | 'list:ordered' | 'quote' | 'code' |
       'callout' | 'divider' | 'pagebreak' | 'table' | 'image' */
    function convertBlock(block, target) {
      var parts = String(target).split(':');
      var type = parts[0];
      var arg = parts[1];
      var keepId = block.id;
      var align = block.align;
      var indent = block.indent || 0;
      var converted;
      if (type === 'list') {
        var items = block.type === 'list' ? clone(block.items) : runsToItems(blockJoinedRuns(block));
        converted = emptyBlock('list', {
          id: keepId, align: align, indent: indent,
          listKind: arg || 'unordered', items: items
        });
      } else if (type === 'table') {
        converted = emptyBlock('table', { id: keepId, rowCount: 3, colCount: 3 });
      } else if (type === 'image') {
        converted = emptyBlock('image', {
          id: keepId, align: 'center',
          caption: runsText(blockJoinedRuns(block))
        });
      } else if (type === 'divider' || type === 'pagebreak') {
        converted = emptyBlock(type, { id: keepId });
      } else {
        converted = emptyBlock(type, {
          id: keepId, align: align, indent: indent,
          level: type === 'heading' ? Number(arg) || 1 : undefined,
          lang: block.type === 'code' ? block.lang : undefined,
          calloutKind: block.type === 'callout' ? block.calloutKind : undefined,
          runs: blockJoinedRuns(block)
        });
      }
      return converted;
    }

    function setBlockStyle(value) {
      if (S.readOnly) return;
      flushCommit();
      var ids = selectedBlockIds();
      if (!ids.length) return;
      var caret = getSelectionInfo();
      ids.forEach(function (id) {
        var idx = blockIndex(id);
        if (idx === -1) return;
        var block = S.doc.blocks[idx];
        if (block.type === 'table' || block.type === 'image' ||
            block.type === 'divider' || block.type === 'pagebreak') return;
        S.doc.blocks[idx] = convertBlock(block, value);
      });
      renderAll();
      markDirty();
      commitNow('段落樣式');
      if (caret) {
        focusUnit(caret.startUnit.blockId, caret.startUnit.itemId,
          caret.startUnit.cell, caret.startOffset, caret.endOffset);
      }
      updateToolbarState();
    }

    function toggleList(kind) {
      if (S.readOnly) return;
      flushCommit();
      var ids = selectedBlockIds();
      if (!ids.length) return;
      var blocks = ids.map(findBlock).filter(Boolean);
      var first = blocks[0];
      var caret = getSelectionInfo();
      if (first && first.type === 'list' && blocks.length === 1) {
        if (first.listKind === kind) {
          /* 取消清單：每個項目變成一個段落 */
          var idx = blockIndex(first.id);
          var paragraphs = (first.items || []).map(function (item, i) {
            return emptyBlock('paragraph', {
              id: i === 0 ? first.id : uid('b'),
              runs: clone(item.runs), indent: item.indent
            });
          });
          if (!paragraphs.length) paragraphs = [emptyBlock('paragraph', { id: first.id })];
          S.doc.blocks.splice.apply(S.doc.blocks, [idx, 1].concat(paragraphs));
        } else {
          first.listKind = kind;
        }
      } else {
        var textBlocks = blocks.filter(function (b) {
          return (BLOCK_META[b.type] && BLOCK_META[b.type].text) || b.type === 'list';
        });
        if (!textBlocks.length) return;
        var items = [];
        textBlocks.forEach(function (b) {
          if (b.type === 'list') items = items.concat(clone(b.items));
          else items = items.concat(runsToItems(blockJoinedRuns(b)));
        });
        var firstIdx = blockIndex(textBlocks[0].id);
        var listBlock = emptyBlock('list', {
          id: textBlocks[0].id, listKind: kind, items: items
        });
        textBlocks.forEach(function (b) {
          var i = blockIndex(b.id);
          if (i !== -1) S.doc.blocks.splice(i, 1);
        });
        S.doc.blocks.splice(clamp(firstIdx, 0, S.doc.blocks.length), 0, listBlock);
        S.activeBlockId = listBlock.id;
      }
      renderAll();
      markDirty();
      commitNow('清單');
      var targetId = S.activeBlockId;
      var units = allUnits().filter(function (u) { return u.blockId === targetId; });
      if (units.length) {
        focusUnit(targetId, units[0].itemId, units[0].cell,
          caret ? caret.startOffset : 0);
      }
      updateToolbarState();
    }

    function setAlign(align) {
      if (S.readOnly) return;
      flushCommit();
      var ids = selectedBlockIds();
      ids.forEach(function (id) {
        var block = findBlock(id);
        if (block) block.align = align;
      });
      ids.forEach(rerenderBlock);
      markDirty();
      commitNow('對齊');
      restoreSelectionFocus();
      updateToolbarState();
    }

    function indentSelection(delta) {
      if (S.readOnly) return;
      flushCommit();
      var info = getSelectionInfo();
      var changedBlocks = [];
      if (info) {
        for (var i = info.startIdx; i <= info.endIdx; i++) {
          var unit = info.units[i];
          if (unit.item) {
            unit.item.indent = clamp((unit.item.indent || 0) + delta, 0, 5);
          } else if (changedBlocks.indexOf(unit.blockId) === -1) {
            unit.block.indent = clamp((unit.block.indent || 0) + delta, 0, 5);
          }
          if (changedBlocks.indexOf(unit.blockId) === -1) changedBlocks.push(unit.blockId);
        }
      } else if (S.activeBlockId) {
        var block = activeBlock();
        if (block) {
          block.indent = clamp((block.indent || 0) + delta, 0, 5);
          changedBlocks.push(block.id);
        }
      }
      changedBlocks.forEach(rerenderBlock);
      markDirty();
      commitNow(delta > 0 ? '增加縮排' : '減少縮排');
      restoreSelectionFocus();
    }

    /* ---------- 文字格式化 ---------- */

    function toggleMark(mark) {
      if (S.readOnly) return;
      var info = getSelectionInfo();
      if (!info) {
        notify('沒有選取範圍', '請先把游標放進文件。');
        return;
      }
      if (info.collapsed) {
        S.pendingMarks = S.pendingMarks || {};
        var unit = findUnit(info.startUnit);
        var current = S.pendingMarks[mark] !== undefined
          ? S.pendingMarks[mark]
          : (unit ? markStateInRuns(unit.getRuns(), info.startOffset, info.endOffset, mark).all : false);
        S.pendingMarks[mark] = !current;
        updateToolbarState();
        restoreSelectionFocus();
        return;
      }
      var allHave = true;
      for (var i = info.startIdx; i <= info.endIdx; i++) {
        var u = info.units[i];
        var text = runsText(u.getRuns());
        var start = i === info.startIdx ? info.startOffset : 0;
        var end = i === info.endIdx ? info.endOffset : text.length;
        if (start === end) continue;
        if (!markStateInRuns(u.getRuns(), start, end, mark).all) { allHave = false; break; }
      }
      applyToSelection(function (runs, start, end) {
        return applyMarkToRuns(runs, start, end, mark, allHave ? false : true);
      }, '格式化');
    }

    function applyMarkValue(mark, value) {
      if (S.readOnly) return;
      var info = getSelectionInfo();
      if (!info) {
        notify('沒有選取範圍', '請先把游標放進文件，或選取文字。');
        return;
      }
      if (info.collapsed) {
        S.pendingMarks = S.pendingMarks || {};
        if (value === false || value === '' || value === null) delete S.pendingMarks[mark];
        else S.pendingMarks[mark] = value;
        updateToolbarState();
        restoreSelectionFocus();
        return;
      }
      applyToSelection(function (runs, start, end) {
        return applyMarkToRuns(runs, start, end, mark, value);
      }, '格式化');
    }

    function clearFormatting() {
      if (S.readOnly) return;
      var info = getSelectionInfo();
      if (!info) return;
      if (info.collapsed) {
        S.pendingMarks = {};
        updateToolbarState();
        restoreSelectionFocus();
        return;
      }
      applyToSelection(function (runs, start, end) {
        return clearFormatInRuns(runs, start, end);
      }, '清除格式');
    }

    function colorPicker(anchor, mark) {
      var colors = mark === 'color' ? TEXT_COLORS : HIGHLIGHT_COLORS;
      popover(anchor, 252, function (pop, close) {
        el('div', { fontWeight: '700', marginBottom: '9px' },
          mark === 'color' ? '文字顏色' : '螢光筆顏色', pop);
        var grid = el('div', {
          display: 'grid', gridTemplateColumns: 'repeat(6,1fr)', gap: '7px'
        }, null, pop);
        colors.forEach(function (color) {
          var swatch = el('button', {
            width: '32px', height: '32px', borderRadius: '8px', cursor: 'pointer',
            border: '1px solid ' + THEME.border, padding: '0',
            background: color || 'linear-gradient(45deg,#fff 46%,#e53935 48%,#e53935 52%,#fff 54%)'
          }, null, grid);
          swatch.type = 'button';
          swatch.title = color || '無標記';
          swatch.addEventListener('mousedown', function (e) { e.preventDefault(); });
          swatch.addEventListener('click', function () {
            if (mark === 'color') S.tb.colorBar.style.background = color;
            else S.tb.highlightBar.style.background = color || '#e0e0e0';
            close();
            applyMarkValue(mark, color || false);
          });
        });
        var row = el('div', {
          display: 'flex', alignItems: 'center', gap: '8px', marginTop: '12px'
        }, null, pop);
        el('span', { fontSize: '12px', color: THEME.muted }, '自訂', row);
        var custom = document.createElement('input');
        custom.type = 'color';
        custom.value = mark === 'color' ? '#1565c0' : '#fff59d';
        css(custom, { width: '44px', height: '30px', padding: '1px', cursor: 'pointer' });
        row.appendChild(custom);
        ghostBtn(row, '套用', function () {
          if (mark === 'color') S.tb.colorBar.style.background = custom.value;
          else S.tb.highlightBar.style.background = custom.value;
          close();
          applyMarkValue(mark, custom.value);
        });
        if (mark === 'color') {
          ghostBtn(row, '預設色', function () {
            close();
            applyMarkValue('color', false);
          });
        }
      });
    }

    /* ---------- 插入輔助 ---------- */

    function insertBlockOfType(type, arg, atEnd) {
      if (S.readOnly) return null;
      var block;
      if (type === 'list') block = emptyBlock('list', { listKind: arg || 'unordered' });
      else if (type === 'heading') block = emptyBlock('heading', { level: Number(arg) || 1 });
      else if (type === 'table') block = emptyBlock('table', { rowCount: 3, colCount: 3 });
      else block = emptyBlock(type);
      var afterId = atEnd ? null : (S.activeBlockId || null);
      var inserted = afterId
        ? insertBlockAfter(afterId, block)
        : insertBlockAt(S.doc.blocks.length, block);
      if (type === 'divider' || type === 'pagebreak' || type === 'image') {
        var para = emptyBlock('paragraph');
        insertBlockAfter(block.id, para, { blockId: para.id, offset: 0 }, '插入段落');
      }
      return inserted;
    }

    function insertTableAtEnd(rows, cols) {
      var block = emptyBlock('table', { rowCount: rows, colCount: cols });
      insertBlockAt(S.doc.blocks.length, block,
        { blockId: block.id, cell: { r: 0, c: 0 }, offset: 0 }, '插入表格');
      showBlockBar(block.id, 'table-bar');
    }

    function tablePicker(anchor) {
      popover(anchor, 264, function (pop, close) {
        el('div', { fontWeight: '700', marginBottom: '4px' }, '插入表格', pop);
        var label = el('div', { color: THEME.muted, fontSize: '12px', marginBottom: '9px' },
          '移動滑鼠選擇大小，點選插入', pop);
        var grid = el('div', {
          display: 'grid', gridTemplateColumns: 'repeat(8,1fr)', gap: '3px'
        }, null, pop);
        var cells = [];
        for (var r = 0; r < 8; r++) {
          for (var c = 0; c < 8; c++) {
            (function (rr, cc) {
              var cell = el('div', {
                height: '24px', border: '1px solid ' + THEME.border,
                borderRadius: '4px', background: '#fff', cursor: 'pointer'
              }, null, grid);
              cell.addEventListener('mouseenter', function () {
                cells.forEach(function (entry) {
                  entry.el.style.background =
                    entry.r <= rr && entry.c <= cc ? THEME.accentSoft : '#fff';
                  entry.el.style.borderColor =
                    entry.r <= rr && entry.c <= cc ? THEME.accent : THEME.border;
                });
                label.textContent = (rr + 1) + ' 列 × ' + (cc + 1) + ' 欄';
              });
              cell.addEventListener('click', function () {
                close();
                var block = emptyBlock('table', { rowCount: rr + 1, colCount: cc + 1 });
                if (S.activeBlockId) {
                  insertBlockAfter(S.activeBlockId, block,
                    { blockId: block.id, cell: { r: 0, c: 0 }, offset: 0 }, '插入表格');
                } else {
                  insertBlockAt(S.doc.blocks.length, block,
                    { blockId: block.id, cell: { r: 0, c: 0 }, offset: 0 }, '插入表格');
                }
                showBlockBar(block.id, 'table-bar');
              });
              cells.push({ el: cell, r: rr, c: cc });
            })(r, c);
          }
        }
        var row = el('div', {
          display: 'flex', gap: '7px', alignItems: 'center', marginTop: '12px'
        }, null, pop);
        el('span', { fontSize: '12px', color: THEME.muted }, '列', row);
        var rowsInput = mkInput(row, '3', '52px');
        rowsInput.value = '3';
        el('span', { fontSize: '12px', color: THEME.muted }, '欄', row);
        var colsInput = mkInput(row, '3', '52px');
        colsInput.value = '3';
        primaryBtn(row, '插入', function () {
          var rr = clamp(Math.round(Number(rowsInput.value) || 3), 1, 30);
          var cc = clamp(Math.round(Number(colsInput.value) || 3), 1, 12);
          close();
          var block = emptyBlock('table', { rowCount: rr, colCount: cc });
          if (S.activeBlockId) {
            insertBlockAfter(S.activeBlockId, block,
              { blockId: block.id, cell: { r: 0, c: 0 }, offset: 0 }, '插入表格');
          } else insertTableAtEnd(rr, cc);
          showBlockBar(block.id, 'table-bar');
        });
      });
    }

    function insertTOCBlock() {
      var toc = tocViaOffice(S.doc);
      if (!toc.length) {
        notify('尚無標題', '文件裡還沒有標題區塊，先加入標題再插入目錄。');
        return;
      }
      var items = toc.map(function (entry) {
        return {
          id: uid('li'),
          runs: [{ text: entry.text }],
          checked: false,
          indent: clamp(entry.level - 1, 0, 5)
        };
      });
      var heading = emptyBlock('heading', { level: 2, runs: [{ text: '目錄' }] });
      var list = emptyBlock('list', { listKind: 'unordered', items: items });
      var idx = S.activeBlockId ? blockIndex(S.activeBlockId) + 1 : S.doc.blocks.length;
      S.doc.blocks.splice(idx, 0, heading, list);
      renderAll();
      markDirty();
      commitNow('插入目錄');
      focusUnit(heading.id, null, null, 2);
    }

    function caretMarks(unit, offset) {
      if (S.pendingMarks && Object.keys(S.pendingMarks).length) {
        var marks = {};
        Object.keys(S.pendingMarks).forEach(function (k) {
          if (S.pendingMarks[k]) marks[k] = S.pendingMarks[k];
        });
        return marks;
      }
      var before = sliceRuns(unit.getRuns(), Math.max(0, offset - 1), offset);
      if (!before.length) return {};
      var marks2 = clone(before[0]);
      delete marks2.text;
      return marks2;
    }

    function insertRunsAtCaret(runs, label) {
      if (S.readOnly) return false;
      flushCommit();
      var info = getSelectionInfo();
      if (!info) {
        var units = allUnits();
        if (!units.length) return false;
        var last = units[units.length - 1];
        focusUnit(last.blockId, last.itemId, last.cell, runsText(last.getRuns()).length);
        info = getSelectionInfo();
        if (!info) return false;
      }
      if (!info.collapsed) {
        applyToSelection(function (r, start, end) {
          return replaceRangeInRuns(r, start, end, []);
        }, label || '取代選取', { restore: true });
        info = getSelectionInfo();
        if (!info) return false;
      }
      var unit = findUnit(info.startUnit);
      if (!unit) return false;
      var insertLength = runsText(runs).length;
      unit.setRuns(replaceRangeInRuns(unit.getRuns(), info.startOffset, info.startOffset, runs));
      rerenderBlock(unit.blockId);
      markDirty();
      commitNow(label || '插入文字');
      focusUnit(unit.blockId, unit.itemId, unit.cell, info.startOffset + insertLength);
      updateStatus();
      return true;
    }

    function insertPlainTextAtCaret(text, label) {
      if (S.readOnly || !text) return false;
      var info = getSelectionInfo();
      var block = info ? findBlock(info.startUnit.blockId) : activeBlock();
      if (!info || !block || block.type === 'code' || text.indexOf('\n') === -1) {
        var unit = info ? findUnit(info.startUnit) : null;
        var marks = unit ? caretMarks(unit, info.startOffset) : {};
        var run = Object.assign({ text: text }, marks);
        return insertRunsAtCaret([run], label || '插入文字');
      }
      /* 多行文字：拆成多個段落區塊 */
      var lines = String(text).split('\n');
      var unit2 = findUnit(info.startUnit);
      if (!unit2 || unit2.item || unit2.cell) {
        return insertRunsAtCaret([{ text: text.replace(/\n+/g, ' ') }], label || '插入文字');
      }
      var parts = splitRunsAt(unit2.getRuns(), info.startOffset);
      var tail = splitRunsAt(unit2.getRuns(), info.endOffset)[1];
      unit2.setRuns(mergeRuns(parts[0].concat([{ text: lines[0] }])));
      var idx = blockIndex(block.id);
      var newBlocks = [];
      for (var i = 1; i < lines.length; i++) {
        var isLast = i === lines.length - 1;
        newBlocks.push(emptyBlock('paragraph', {
          runs: mergeRuns([{ text: lines[i] }].concat(isLast ? tail : []))
        }));
      }
      S.doc.blocks.splice.apply(S.doc.blocks, [idx + 1, 0].concat(newBlocks));
      renderAll();
      markDirty();
      commitNow(label || '貼上文字');
      var lastBlock = newBlocks[newBlocks.length - 1];
      focusUnit(lastBlock.id, null, null, lines[lines.length - 1].length);
      return true;
    }

    function insertDate() {
      var d = new Date();
      insertPlainTextAtCaret(
        d.getFullYear() + ' 年 ' + (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日', '插入日期');
    }
    function insertTime() {
      var d = new Date();
      insertPlainTextAtCaret(pad2(d.getHours()) + ':' + pad2(d.getMinutes()), '插入時間');
    }

    function symbolPicker(anchor, symbols, title) {
      rememberSelection();
      popover(anchor, 330, function (pop, close) {
        el('div', { fontWeight: '700', marginBottom: '9px' }, title, pop);
        var grid = el('div', {
          display: 'grid', gridTemplateColumns: 'repeat(10,1fr)', gap: '3px'
        }, null, pop);
        symbols.forEach(function (symbol) {
          var b = mkBtn(grid, symbol, symbol, function () {
            close();
            restoreSelectionFocus();
            insertPlainTextAtCaret(symbol, title);
          }, { keepSelection: false, padding: '5px 0', fontSize: '16px' });
          b.style.textAlign = 'center';
        });
      }, { alignRight: true });
    }

    /* ---------- 區塊選單 / 插入選單 ---------- */

    function insertMenu(anchor, afterBlockId) {
      var items = SLASH_ITEMS.filter(function (s) { return s.id !== 'date'; }).map(function (s) {
        return {
          label: s.label, icon: s.icon,
          fn: function () { applyInsertChoice(s.id, afterBlockId); }
        };
      });
      dropdown(anchor, items, { width: 220 });
    }

    function applyInsertChoice(choiceId, afterBlockId) {
      if (choiceId === 'table') {
        var table = emptyBlock('table', { rowCount: 3, colCount: 3 });
        insertBlockAfter(afterBlockId, table,
          { blockId: table.id, cell: { r: 0, c: 0 }, offset: 0 }, '插入表格');
        showBlockBar(table.id, 'table-bar');
        return;
      }
      if (choiceId === 'image') {
        S.activeBlockId = afterBlockId;
        imageDialog(false);
        return;
      }
      if (choiceId === 'toc') {
        S.activeBlockId = afterBlockId;
        insertTOCBlock();
        return;
      }
      var parts = choiceId.split(':');
      var block;
      if (parts[0] === 'list') block = emptyBlock('list', { listKind: parts[1] });
      else if (parts[0] === 'heading') block = emptyBlock('heading', { level: Number(parts[1]) || 1 });
      else block = emptyBlock(parts[0]);
      insertBlockAfter(afterBlockId, block, { blockId: block.id, offset: 0 }, '插入區塊');
      if (block.type === 'divider' || block.type === 'pagebreak') {
        var para = emptyBlock('paragraph');
        insertBlockAfter(block.id, para, { blockId: para.id, offset: 0 }, '插入段落');
      }
    }

    function blockMenu(anchor, blockId) {
      var block = findBlock(blockId);
      if (!block) return;
      var idx = blockIndex(blockId);
      S.activeBlockId = blockId;
      updateActiveWrapper();
      var items = [
        { label: '上移區塊', icon: '⬆', shortcut: 'Ctrl+Shift+↑', disabled: idx <= 0,
          fn: function () { moveBlockById(blockId, idx - 1); } },
        { label: '下移區塊', icon: '⬇', shortcut: 'Ctrl+Shift+↓',
          disabled: idx >= S.doc.blocks.length - 1,
          fn: function () { moveBlockById(blockId, idx + 1); } },
        { label: '複製區塊', icon: '⧉', shortcut: 'Ctrl+D',
          fn: function () { duplicateBlockById(blockId); } },
        { label: '在上方插入段落', icon: '＋',
          fn: function () {
            var para = emptyBlock('paragraph');
            insertBlockAt(idx, para, { blockId: para.id, offset: 0 }, '插入段落');
          } },
        { label: '在下方插入段落', icon: '＋',
          fn: function () {
            var para = emptyBlock('paragraph');
            insertBlockAt(idx + 1, para, { blockId: para.id, offset: 0 }, '插入段落');
          } },
        { label: '複製區塊文字', icon: '📋', fn: function () {
            copyTextToClipboard(blockPlainText(block), '區塊文字已複製');
          } },
        { sep: true },
        { label: '轉換為…', disabled: true }
      ];
      [
        ['paragraph', '段落'], ['heading:1', '標題 1'], ['heading:2', '標題 2'],
        ['heading:3', '標題 3'], ['quote', '引言'], ['code', '程式碼'],
        ['callout', '提示框'], ['list:unordered', '項目清單'],
        ['list:ordered', '編號清單'], ['list:checklist', '核取清單'],
        ['divider', '分隔線'], ['pagebreak', '分頁符']
      ].forEach(function (pair) {
        var isCurrent = pair[0] === block.type ||
          (pair[0] === 'heading:' + block.level && block.type === 'heading') ||
          (pair[0] === 'list:' + block.listKind && block.type === 'list');
        items.push({
          label: pair[1], checked: isCurrent,
          fn: function () {
            var i = blockIndex(blockId);
            if (i === -1) return;
            S.doc.blocks[i] = convertBlock(S.doc.blocks[i], pair[0]);
            renderAll();
            markDirty();
            commitNow('轉換區塊');
            var units = allUnits().filter(function (u) { return u.blockId === blockId; });
            if (units.length) focusUnit(blockId, units[0].itemId, units[0].cell, 0);
          }
        });
      });
      items.push({ sep: true });
      items.push({
        label: '刪除區塊', icon: '🗑', danger: true,
        shortcut: 'Ctrl+Shift+⌫',
        fn: function () { deleteBlockById(blockId, true); }
      });
      dropdown(anchor, items, { width: 240 });
    }

    /* ---------- 表格操作 ---------- */

    function tableAction(block, action) {
      if (S.readOnly) return;
      flushCommit();
      var cell = S.activeCell && S.activeCell.blockId === block.id
        ? S.activeCell : { r: 0, c: 0 };
      var rows = block.rows;
      var colCount = rows.length ? rows[0].length : 0;
      function emptyCell() { return { runs: [], align: 'left', header: false }; }
      switch (action) {
        case 'add-row': {
          var newRow = [];
          for (var c = 0; c < colCount; c++) newRow.push(emptyCell());
          rows.splice(cell.r + 1, 0, newRow);
          break;
        }
        case 'del-row':
          if (rows.length <= 1) { notify('無法刪除', '表格至少要保留一列。'); return; }
          rows.splice(cell.r, 1);
          cell.r = clamp(cell.r, 0, rows.length - 1);
          break;
        case 'add-col':
          rows.forEach(function (row) { row.splice(cell.c + 1, 0, emptyCell()); });
          block.colWidths = null;
          break;
        case 'del-col':
          if (colCount <= 1) { notify('無法刪除', '表格至少要保留一欄。'); return; }
          rows.forEach(function (row) { row.splice(cell.c, 1); });
          block.colWidths = null;
          cell.c = clamp(cell.c, 0, colCount - 2);
          break;
        case 'toggle-header':
          block.headerRow = !block.headerRow;
          break;
        case 'cell-left': case 'cell-center': case 'cell-right': {
          var align = action.replace('cell-', '');
          if (rows[cell.r] && rows[cell.r][cell.c]) rows[cell.r][cell.c].align = align;
          break;
        }
        case 'del-table':
          deleteBlockById(block.id, true);
          return;
        default:
          return;
      }
      rerenderBlock(block.id);
      markDirty();
      commitNow('表格操作');
      focusUnit(block.id, null, { r: cell.r, c: cell.c }, 0);
      showBlockBar(block.id, 'table-bar');
    }

    /* ---------- 剪貼簿 ---------- */

    function copyTextToClipboard(text, successMessage) {
      function fallback() {
        var ta = document.createElement('textarea');
        ta.value = text;
        css(ta, { position: 'fixed', opacity: '0', left: '-9999px' });
        document.body.appendChild(ta);
        ta.select();
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        document.body.removeChild(ta);
        notify(ok ? '已複製' : '複製失敗', ok ? successMessage : '瀏覽器不允許自動複製，請手動選取複製。');
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          notify('已複製', successMessage);
        }, fallback);
      } else fallback();
    }

    function execClipboard(command) {
      restoreSelectionFocus();
      var ok = false;
      try { ok = document.execCommand(command); } catch (e) { ok = false; }
      if (!ok) notify('無法執行', '請使用鍵盤快捷鍵 Ctrl+' + (command === 'cut' ? 'X' : 'C') + '。');
    }

    function pasteFromClipboard() {
      restoreSelectionFocus();
      if (navigator.clipboard && navigator.clipboard.readText) {
        navigator.clipboard.readText().then(function (text) {
          if (text) insertPlainTextAtCaret(text, '貼上');
          else notify('剪貼簿是空的', '沒有可貼上的文字。');
        }, function () {
          notify('無法讀取剪貼簿', '請使用 Ctrl+V 貼上。');
        });
      } else {
        notify('無法讀取剪貼簿', '請使用 Ctrl+V 貼上。');
      }
    }

    function selectCurrentBlock() {
      var info = getSelectionInfo();
      if (!info) return;
      var unit = findUnit(info.startUnit);
      if (!unit) return;
      var elm = editableElFor(unit.blockId, unit.itemId, unit.cell);
      if (elm) setSelectionInEditable(elm, 0, runsText(unit.getRuns()).length);
    }

    /* ================================================================
       編輯互動：輸入同步、Markdown 快捷、斜線選單
       ================================================================ */

    S.unitTextCache = {};
    S.composing = false;

    var updateStatusSoon = debounce(function () { updateStatus(); }, 350);
    var updateTOCSoon = debounce(function () { updateTOC(); }, 450);

    function cacheUnitText(desc, text) {
      S.unitTextCache[unitKey(desc)] = text;
    }

    function diffInsertedSegment(prevText, nextText) {
      var start = 0;
      var maxStart = Math.min(prevText.length, nextText.length);
      while (start < maxStart && prevText.charAt(start) === nextText.charAt(start)) start++;
      var prevEnd = prevText.length;
      var nextEnd = nextText.length;
      while (prevEnd > start && nextEnd > start &&
             prevText.charAt(prevEnd - 1) === nextText.charAt(nextEnd - 1)) {
        prevEnd--;
        nextEnd--;
      }
      return { start: start, end: nextEnd, removed: prevEnd - start };
    }

    function handleEditableInput(editable) {
      if (S.readOnly || S.composing) return;
      var desc = unitDescFromEditable(editable);
      var unit = findUnit(desc);
      if (!unit) return;
      var block = unit.block;
      var prevText = S.unitTextCache[unitKey(desc)];
      if (prevText === undefined) prevText = runsText(unit.getRuns());
      var runs = htmlToRuns(editable);
      var text = runsText(runs);

      /* 待套用格式（游標處切換 B/I 等後打字） */
      if (S.pendingMarks && Object.keys(S.pendingMarks).length && text.length > prevText.length) {
        var seg = diffInsertedSegment(prevText, text);
        if (seg.end > seg.start && seg.removed === 0) {
          Object.keys(S.pendingMarks).forEach(function (mark) {
            runs = applyMarkToRuns(runs, seg.start, seg.end, mark, S.pendingMarks[mark]);
          });
          unit.setRuns(runs);
          cacheUnitText(desc, text);
          rerenderBlock(block.id);
          focusUnit(desc.blockId, desc.itemId, desc.cell, seg.end);
          markDirty();
          scheduleCommit();
          updateStatusSoon();
          scheduleGuides();
          return;
        }
      }

      unit.setRuns(runs);
      cacheUnitText(desc, text);

      if (tryMarkdownShortcut(block, unit, desc, text)) return;
      if (tryInlineAutoformat(block, unit, desc, text)) return;

      updatePlaceholder(editable);
      if (block.type === 'code') {
        var wrap = S.blockEls[block.id];
        var gutter = wrap && wrap.querySelector('[data-role="code-gutter"]');
        if (gutter) gutter.textContent = codeLineNumbers(text);
      }
      checkSlashMenu(block, desc, text);
      markDirty();
      scheduleCommit();
      updateStatusSoon();
      if (block.type === 'heading') updateTOCSoon();
      scheduleGuides();
    }

    function convertAndFocus(block, target, offset) {
      flushCommit();
      var idx = blockIndex(block.id);
      if (idx === -1) return;
      S.doc.blocks[idx] = convertBlock(block, target);
      var converted = S.doc.blocks[idx];
      renderAll();
      markDirty();
      commitNow('轉換區塊');
      var units = allUnits().filter(function (u) { return u.blockId === converted.id; });
      if (units.length) {
        focusUnit(converted.id, units[0].itemId, units[0].cell, offset || 0);
        cacheUnitText(units[0], runsText(units[0].getRuns()));
      }
    }

    function tryMarkdownShortcut(block, unit, desc, text) {
      if (block.type !== 'paragraph' || unit.item || unit.cell) return false;
      var info = getSelectionInfo();
      if (!info || !info.collapsed || info.startOffset !== text.length) return false;
      var heading = text.match(/^(#{1,6}) $/);
      if (heading) {
        block.runs = [];
        convertAndFocus(block, 'heading:' + heading[1].length, 0);
        return true;
      }
      if (/^[-*+] $/.test(text)) {
        block.runs = [];
        convertAndFocus(block, 'list:unordered', 0);
        return true;
      }
      if (/^\d+[.)] $/.test(text)) {
        block.runs = [];
        convertAndFocus(block, 'list:ordered', 0);
        return true;
      }
      if (/^> $/.test(text)) {
        block.runs = [];
        convertAndFocus(block, 'quote', 0);
        return true;
      }
      if (/^\[ ?\] $/.test(text)) {
        block.runs = [];
        convertAndFocus(block, 'list:checklist', 0);
        return true;
      }
      if (/^\[x\] $/i.test(text)) {
        block.runs = [];
        var idx = blockIndex(block.id);
        S.doc.blocks[idx] = convertBlock(block, 'list:checklist');
        if (S.doc.blocks[idx].items[0]) S.doc.blocks[idx].items[0].checked = true;
        renderAll();
        markDirty();
        commitNow('核取清單');
        var units = allUnits().filter(function (u) { return u.blockId === block.id; });
        if (units.length) focusUnit(block.id, units[0].itemId, null, 0);
        return true;
      }
      return false;
    }

    function tryInlineAutoformat(block, unit, desc, text) {
      if (block.type === 'code') return false;
      var info = getSelectionInfo();
      if (!info || !info.collapsed) return false;
      var caret = info.startOffset;
      var before = text.slice(0, caret);
      var patterns = [
        { re: /\*\*([^*]+)\*\*$/, mark: 'bold', markerLen: 2 },
        { re: /__([^_]+)__$/, mark: 'bold', markerLen: 2 },
        { re: /~~([^~]+)~~$/, mark: 'strike', markerLen: 2 },
        { re: /`([^`]+)`$/, mark: 'code', markerLen: 1 },
        { re: /(^|[^*])\*([^*\n]+)\*$/, mark: 'italic', markerLen: 1, prefixGroup: 1 },
        { re: /(^|[^_])_([^_\n]+)_$/, mark: 'italic', markerLen: 1, prefixGroup: 1 }
      ];
      for (var i = 0; i < patterns.length; i++) {
        var p = patterns[i];
        var m = before.match(p.re);
        if (!m) continue;
        var content = p.prefixGroup ? m[2] : m[1];
        if (!content || !content.trim()) continue;
        var matchStart = caret - m[0].length + (p.prefixGroup ? m[1].length : 0);
        var contentStart = matchStart + p.markerLen;
        var contentEnd = contentStart + content.length;
        var runs = unit.getRuns();
        runs = replaceRangeInRuns(runs, contentEnd, caret, []);
        runs = replaceRangeInRuns(runs, matchStart, contentStart, []);
        runs = applyMarkToRuns(runs, matchStart, matchStart + content.length, p.mark, true);
        unit.setRuns(runs);
        cacheUnitText(desc, runsText(runs));
        rerenderBlock(block.id);
        focusUnit(desc.blockId, desc.itemId, desc.cell, matchStart + content.length);
        markDirty();
        scheduleCommit();
        updateStatusSoon();
        return true;
      }
      return false;
    }

    /* ---------- 斜線指令選單 ---------- */

    function closeSlashMenu() {
      if (S.slash && S.slash.el && S.slash.el.parentNode) {
        S.slash.el.parentNode.removeChild(S.slash.el);
      }
      S.slash = null;
    }

    function checkSlashMenu(block, desc, text) {
      if (block.type !== 'paragraph' || desc.itemId || desc.cell) {
        closeSlashMenu();
        return;
      }
      var m = text.match(/^\/([^\s/]*)$/);
      var info = getSelectionInfo();
      if (!m || !info || info.startOffset !== text.length) {
        closeSlashMenu();
        return;
      }
      var query = m[1].toLowerCase();
      var items = SLASH_ITEMS.filter(function (item) {
        if (!query) return true;
        return item.label.indexOf(query) !== -1 ||
          item.keys.toLowerCase().indexOf(query) !== -1 ||
          item.id.indexOf(query) !== -1;
      });
      if (!items.length) {
        closeSlashMenu();
        return;
      }
      if (!S.slash || S.slash.blockId !== block.id) {
        closeSlashMenu();
        var menuEl = el('div', {
          position: 'absolute', width: '292px', maxHeight: '340px', overflowY: 'auto',
          background: THEME.barBg, color: THEME.text, border: '1px solid ' + THEME.border,
          borderRadius: '12px', boxShadow: '0 16px 42px rgba(15,23,42,.30)',
          padding: '6px', zIndex: '320', pointerEvents: 'auto', boxSizing: 'border-box'
        });
        overlayLayer.appendChild(menuEl);
        S.slash = { blockId: block.id, query: query, index: 0, items: items, el: menuEl };
      }
      S.slash.query = query;
      S.slash.items = items;
      S.slash.index = clamp(S.slash.index || 0, 0, items.length - 1);
      renderSlashMenu();
      var wrap = S.blockEls[block.id];
      if (wrap) {
        var rootRect = root.getBoundingClientRect();
        var wrapRect = wrap.getBoundingClientRect();
        var menuH = S.slash.el.offsetHeight || 300;
        var top = wrapRect.bottom - rootRect.top + 4;
        if (top + menuH > rootRect.height - 8) {
          top = Math.max(8, wrapRect.top - rootRect.top - menuH - 4);
        }
        S.slash.el.style.left = clamp(wrapRect.left - rootRect.left, 8,
          Math.max(8, rootRect.width - 300)) + 'px';
        S.slash.el.style.top = top + 'px';
      }
    }

    function renderSlashMenu() {
      if (!S.slash) return;
      var menuEl = S.slash.el;
      menuEl.textContent = '';
      el('div', {
        fontSize: '11px', color: THEME.muted, padding: '5px 9px 3px', fontWeight: '700'
      }, '插入區塊（↑↓ 選擇，Enter 確認，Esc 取消）', menuEl);
      S.slash.items.forEach(function (item, i) {
        var row = el('div', {
          display: 'flex', alignItems: 'center', gap: '10px', padding: '7px 9px',
          borderRadius: '8px', cursor: 'pointer',
          background: i === S.slash.index ? THEME.accentSoft : 'transparent'
        }, null, menuEl);
        el('span', {
          width: '34px', height: '34px', flex: '0 0 auto', display: 'flex',
          alignItems: 'center', justifyContent: 'center', background: '#fff',
          border: '1px solid ' + THEME.border, borderRadius: '8px', fontSize: '14px'
        }, item.icon, row);
        var texts = el('div', { flex: '1 1 auto', minWidth: '0' }, null, row);
        el('div', { fontWeight: '600', fontSize: '13px' }, item.label, texts);
        el('div', { fontSize: '11.5px', color: THEME.muted }, item.hint, texts);
        row.addEventListener('mouseenter', function () {
          S.slash.index = i;
          renderSlashMenu();
        });
        row.addEventListener('mousedown', function (e) { e.preventDefault(); });
        row.addEventListener('click', function () { applySlashItem(item); });
      });
    }

    function applySlashItem(item) {
      var blockId = S.slash ? S.slash.blockId : S.activeBlockId;
      closeSlashMenu();
      var block = findBlock(blockId);
      if (!block) return;
      block.runs = [];
      if (item.id === 'date') {
        renderAll();
        focusUnit(block.id, null, null, 0);
        insertDate();
        return;
      }
      if (item.id === 'toc') {
        renderAll();
        S.activeBlockId = block.id;
        focusUnit(block.id, null, null, 0);
        insertTOCBlock();
        return;
      }
      if (item.id === 'image') {
        var idx = blockIndex(block.id);
        var image = emptyBlock('image', { id: block.id, align: 'center' });
        S.doc.blocks[idx] = image;
        renderAll();
        markDirty();
        commitNow('插入圖片');
        S.activeBlockId = image.id;
        showBlockBar(image.id, 'image-bar');
        imageDialog(false, image);
        return;
      }
      if (item.id === 'table') {
        var tIdx = blockIndex(block.id);
        var table = emptyBlock('table', { id: block.id, rowCount: 3, colCount: 3 });
        S.doc.blocks[tIdx] = table;
        renderAll();
        markDirty();
        commitNow('插入表格');
        focusUnit(table.id, null, { r: 0, c: 0 }, 0);
        showBlockBar(table.id, 'table-bar');
        return;
      }
      convertAndFocus(block, item.id, 0);
      if (item.id === 'divider' || item.id === 'pagebreak') {
        var para = emptyBlock('paragraph');
        insertBlockAfter(block.id, para, { blockId: para.id, offset: 0 }, '插入段落');
      }
    }

    /* ---------- Enter / Backspace / Tab 等區塊編輯 ---------- */

    function splitTextBlock(block, offset) {
      var parts = splitRunsAt(block.runs, offset);
      var text = runsText(block.runs);
      if (!text && block.type !== 'paragraph') {
        convertAndFocus(block, 'paragraph', 0);
        return;
      }
      block.runs = parts[0];
      var newType = block.type === 'heading' ? 'paragraph' : block.type;
      var newBlock = emptyBlock(newType, {
        align: block.align, indent: block.indent,
        lang: block.lang, calloutKind: block.calloutKind,
        runs: parts[1]
      });
      insertBlockAfter(block.id, newBlock,
        { blockId: newBlock.id, offset: 0 }, '分割區塊');
      cacheUnitText({ blockId: newBlock.id, itemId: null, cell: null }, runsText(parts[1]));
    }

    function exitListItem(block, item) {
      var itemIdx = block.items.indexOf(item);
      var para = emptyBlock('paragraph', { runs: clone(item.runs), indent: item.indent });
      var tailItems = block.items.slice(itemIdx + 1);
      block.items = block.items.slice(0, itemIdx);
      var idx = blockIndex(block.id);
      var inserts = [];
      if (!block.items.length) {
        S.doc.blocks.splice(idx, 1);
        inserts.push(para);
        if (tailItems.length) {
          inserts.push(emptyBlock('list', { listKind: block.listKind, items: tailItems }));
        }
        S.doc.blocks.splice.apply(S.doc.blocks, [idx, 0].concat(inserts));
      } else {
        inserts.push(para);
        if (tailItems.length) {
          inserts.push(emptyBlock('list', { listKind: block.listKind, items: tailItems }));
        }
        S.doc.blocks.splice.apply(S.doc.blocks, [idx + 1, 0].concat(inserts));
      }
      S.activeBlockId = para.id;
      afterStructural({ blockId: para.id, offset: 0 }, '離開清單');
    }

    function splitListItem(block, item, offset) {
      var text = runsText(item.runs);
      if (!text) {
        if (item.indent > 0) {
          item.indent--;
          rerenderBlock(block.id);
          markDirty();
          commitNow('減少縮排');
          focusUnit(block.id, item.id, null, 0);
        } else {
          exitListItem(block, item);
        }
        return;
      }
      var parts = splitRunsAt(item.runs, offset);
      item.runs = parts[0];
      var newItem = {
        id: uid('li'), runs: parts[1], checked: false, indent: item.indent
      };
      var idx = block.items.indexOf(item);
      block.items.splice(idx + 1, 0, newItem);
      renderAll();
      markDirty();
      commitNow('新增清單項目');
      focusUnit(block.id, newItem.id, null, 0);
      cacheUnitText({ blockId: block.id, itemId: newItem.id, cell: null }, runsText(parts[1]));
    }

    function mergeWithPreviousBlock(block) {
      var idx = blockIndex(block.id);
      if (idx <= 0) return false;
      var prev = S.doc.blocks[idx - 1];
      var currentRuns = blockJoinedRuns(block);
      if (BLOCK_META[prev.type] && BLOCK_META[prev.type].text) {
        var prevLength = runsText(prev.runs).length;
        prev.runs = mergeRuns((prev.runs || []).concat(currentRuns));
        S.doc.blocks.splice(idx, 1);
        S.activeBlockId = prev.id;
        afterStructural({ blockId: prev.id, offset: prevLength }, '合併區塊');
        return true;
      }
      if (prev.type === 'list' && prev.items.length) {
        var lastItem = prev.items[prev.items.length - 1];
        var itemLength = runsText(lastItem.runs).length;
        lastItem.runs = mergeRuns(lastItem.runs.concat(currentRuns));
        S.doc.blocks.splice(idx, 1);
        S.activeBlockId = prev.id;
        afterStructural({ blockId: prev.id, itemId: lastItem.id, offset: itemLength }, '合併區塊');
        return true;
      }
      if (!runsText(currentRuns)) {
        S.doc.blocks.splice(idx, 1);
        S.activeBlockId = prev.id;
        var units = allUnits().filter(function (u) { return u.blockId === prev.id; });
        afterStructural(units.length
          ? { blockId: prev.id, itemId: units[units.length - 1].itemId,
              cell: units[units.length - 1].cell,
              offset: runsText(units[units.length - 1].getRuns()).length }
          : { blockId: prev.id, offset: 0 }, '刪除空區塊');
        return true;
      }
      return false;
    }

    function mergeWithNextBlock(block) {
      var idx = blockIndex(block.id);
      if (idx === -1 || idx >= S.doc.blocks.length - 1) return false;
      var next = S.doc.blocks[idx + 1];
      var caretOffset = runsText(block.runs || []).length;
      if (BLOCK_META[next.type] && BLOCK_META[next.type].text) {
        block.runs = mergeRuns((block.runs || []).concat(next.runs || []));
        S.doc.blocks.splice(idx + 1, 1);
        afterStructural({ blockId: block.id, offset: caretOffset }, '合併區塊');
        return true;
      }
      if (next.type === 'list' && next.items.length) {
        var firstItem = next.items[0];
        block.runs = mergeRuns((block.runs || []).concat(firstItem.runs));
        next.items.splice(0, 1);
        if (!next.items.length) S.doc.blocks.splice(idx + 1, 1);
        afterStructural({ blockId: block.id, offset: caretOffset }, '合併區塊');
        return true;
      }
      if (next.type === 'divider' || next.type === 'pagebreak') {
        S.doc.blocks.splice(idx + 1, 1);
        afterStructural({ blockId: block.id, offset: caretOffset }, '刪除分隔區塊');
        return true;
      }
      return false;
    }

    function handleBlockKeydown(e) {
      var editable = editableAncestor(e.target);
      if (!editable) return;
      var desc = unitDescFromEditable(editable);
      var unit = findUnit(desc);
      if (!unit) return;
      var block = unit.block;
      var info = getSelectionInfo();

      if (S.slash && S.slash.blockId === block.id) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          var delta = e.key === 'ArrowDown' ? 1 : -1;
          S.slash.index = (S.slash.index + delta + S.slash.items.length) % S.slash.items.length;
          renderSlashMenu();
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          applySlashItem(S.slash.items[S.slash.index]);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          closeSlashMenu();
          return;
        }
      }
      if (S.readOnly) return;
      if (S.composing || e.isComposing) return;

      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        var para = emptyBlock('paragraph');
        insertBlockAfter(block.id, para, { blockId: para.id, offset: 0 }, '插入段落');
        return;
      }

      if (e.key === 'Enter') {
        var text = runsText(unit.getRuns());
        if (block.type === 'paragraph' && !unit.item && !unit.cell) {
          if (/^```\s*$/.test(text.trim())) {
            e.preventDefault();
            block.runs = [];
            convertAndFocus(block, 'code', 0);
            return;
          }
          if (/^(-{3,}|\*{3,})$/.test(text.trim())) {
            e.preventDefault();
            block.runs = [];
            convertAndFocus(block, 'divider', 0);
            var afterPara = emptyBlock('paragraph');
            insertBlockAfter(block.id, afterPara,
              { blockId: afterPara.id, offset: 0 }, '插入段落');
            return;
          }
        }
        if (e.shiftKey || block.type === 'code') {
          if (unit.cell && !e.shiftKey) {
            /* 表格 Enter 移到下一格（下方處理） */
          } else {
            e.preventDefault();
            var marks = info ? caretMarks(unit, info.startOffset) : {};
            insertRunsAtCaret([Object.assign({ text: '\n' }, marks)], '換行');
            return;
          }
        }
        e.preventDefault();
        if (!info) return;
        if (!info.collapsed) {
          applyToSelection(function (runs, start, end) {
            return replaceRangeInRuns(runs, start, end, []);
          }, '刪除選取');
          info = getSelectionInfo();
          if (!info) return;
          unit = findUnit(info.startUnit);
          block = unit.block;
        }
        if (unit.cell) {
          var rows = block.rows.length;
          var cols = block.rows[0] ? block.rows[0].length : 0;
          var nextR = unit.cell.r + 1;
          var nextC = unit.cell.c;
          if (nextR >= rows) {
            if (nextC + 1 < cols) { nextR = 0; nextC++; }
            else {
              tableAction(block, 'add-row');
              return;
            }
          }
          focusUnit(block.id, null, { r: nextR, c: nextC }, 0);
          showBlockBar(block.id, 'table-bar');
          return;
        }
        if (unit.item) {
          splitListItem(block, unit.item, info.startOffset);
          return;
        }
        splitTextBlock(block, info.startOffset);
        return;
      }

      if (e.key === 'Backspace' && info && info.collapsed && info.startOffset === 0) {
        if (unit.cell) return;
        e.preventDefault();
        if (unit.item) {
          var itemIdx = block.items.indexOf(unit.item);
          if (unit.item.indent > 0) {
            unit.item.indent--;
            rerenderBlock(block.id);
            markDirty();
            commitNow('減少縮排');
            focusUnit(block.id, unit.item.id, null, 0);
          } else if (itemIdx > 0) {
            var prevItem = block.items[itemIdx - 1];
            var prevLength = runsText(prevItem.runs).length;
            prevItem.runs = mergeRuns(prevItem.runs.concat(unit.item.runs));
            block.items.splice(itemIdx, 1);
            renderAll();
            markDirty();
            commitNow('合併清單項目');
            focusUnit(block.id, prevItem.id, null, prevLength);
          } else {
            exitListItem(block, unit.item);
          }
          return;
        }
        if (block.type !== 'paragraph' && block.type !== 'heading') {
          convertAndFocus(block, 'paragraph', 0);
          return;
        }
        if (block.type === 'heading') {
          convertAndFocus(block, 'paragraph', 0);
          return;
        }
        if ((block.indent || 0) > 0) {
          block.indent--;
          rerenderBlock(block.id);
          markDirty();
          commitNow('減少縮排');
          focusUnit(block.id, null, null, 0);
          return;
        }
        mergeWithPreviousBlock(block);
        return;
      }

      if (e.key === 'Delete' && info && info.collapsed) {
        var unitText = runsText(unit.getRuns());
        if (info.startOffset >= unitText.length && !unit.item && !unit.cell) {
          if (mergeWithNextBlock(block)) e.preventDefault();
          return;
        }
        if (unit.item && info.startOffset >= unitText.length) {
          var idx2 = block.items.indexOf(unit.item);
          if (idx2 < block.items.length - 1) {
            e.preventDefault();
            var nextItem = block.items[idx2 + 1];
            unit.item.runs = mergeRuns(unit.item.runs.concat(nextItem.runs));
            block.items.splice(idx2 + 1, 1);
            renderAll();
            markDirty();
            commitNow('合併清單項目');
            focusUnit(block.id, unit.item.id, null, unitText.length);
          }
          return;
        }
      }

      if (e.key === 'Tab') {
        e.preventDefault();
        if (unit.cell) {
          var allCells = allUnits().filter(function (u) { return u.blockId === block.id; });
          var cellIdx = -1;
          allCells.forEach(function (u, i) {
            if (u.cell && u.cell.r === unit.cell.r && u.cell.c === unit.cell.c) cellIdx = i;
          });
          var targetIdx = cellIdx + (e.shiftKey ? -1 : 1);
          if (targetIdx >= allCells.length) {
            S.activeCell = { blockId: block.id, r: unit.cell.r, c: unit.cell.c };
            tableAction(block, 'add-row');
            var newRow = block.rows.length - 1;
            focusUnit(block.id, null, { r: newRow, c: 0 }, 0);
            showBlockBar(block.id, 'table-bar');
          } else if (targetIdx >= 0) {
            var target = allCells[targetIdx];
            focusUnit(block.id, null, target.cell, 0);
            showBlockBar(block.id, 'table-bar');
          }
          return;
        }
        if (block.type === 'code' && !e.shiftKey) {
          insertRunsAtCaret([{ text: '  ' }], '縮排');
          return;
        }
        indentSelection(e.shiftKey ? -1 : 1);
        return;
      }

      if (info && info.collapsed && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        var currentText = runsText(unit.getRuns());
        var units = info.units;
        if (e.key === 'ArrowLeft' && info.startOffset === 0 && info.startIdx > 0) {
          e.preventDefault();
          var prevUnit = units[info.startIdx - 1];
          focusUnit(prevUnit.blockId, prevUnit.itemId, prevUnit.cell,
            runsText(prevUnit.getRuns()).length);
          return;
        }
        if (e.key === 'ArrowRight' && info.startOffset >= currentText.length &&
            info.startIdx < units.length - 1) {
          e.preventDefault();
          var nextUnit = units[info.startIdx + 1];
          focusUnit(nextUnit.blockId, nextUnit.itemId, nextUnit.cell, 0);
          return;
        }
      }

      if (info && info.collapsed && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        try {
          var sel = window.getSelection();
          var range = sel.getRangeAt(0);
          var caretRect = range.getBoundingClientRect();
          var editRect = editable.getBoundingClientRect();
          if (caretRect.height > 0 && editRect.height > 0) {
            var lineHeight = parseFloat(window.getComputedStyle(editable).lineHeight) || 24;
            var units2 = info.units;
            if (e.key === 'ArrowUp' && caretRect.top - editRect.top < lineHeight * 0.85 &&
                info.startIdx > 0) {
              e.preventDefault();
              var prevU = units2[info.startIdx - 1];
              focusUnit(prevU.blockId, prevU.itemId, prevU.cell,
                Math.min(info.startOffset, runsText(prevU.getRuns()).length));
              return;
            }
            if (e.key === 'ArrowDown' &&
                editRect.bottom - caretRect.bottom < lineHeight * 0.85 &&
                info.startIdx < units2.length - 1) {
              e.preventDefault();
              var nextU = units2[info.startIdx + 1];
              focusUnit(nextU.blockId, nextU.itemId, nextU.cell,
                Math.min(info.startOffset, runsText(nextU.getRuns()).length));
              return;
            }
          }
        } catch (err) { /* 忽略量測失敗 */ }
      }
    }

    /* ---------- 區塊事件委派 ---------- */

    blocksEl.addEventListener('input', function (e) {
      var editable = editableAncestor(e.target);
      if (editable) handleEditableInput(editable);
    });
    blocksEl.addEventListener('compositionstart', function () { S.composing = true; });
    blocksEl.addEventListener('compositionend', function (e) {
      S.composing = false;
      var editable = editableAncestor(e.target);
      if (editable) setTimeout(function () { handleEditableInput(editable); }, 0);
    });
    blocksEl.addEventListener('keydown', handleBlockKeydown);

    blocksEl.addEventListener('focusin', function (e) {
      var editable = editableAncestor(e.target);
      if (editable) {
        var desc = unitDescFromEditable(editable);
        S.activeBlockId = desc.blockId;
        S.activeItemId = desc.itemId;
        S.activeCell = desc.cell
          ? { blockId: desc.blockId, r: desc.cell.r, c: desc.cell.c } : null;
        var unit = findUnit(desc);
        if (unit) cacheUnitText(desc, runsText(unit.getRuns()));
        var block = findBlock(desc.blockId);
        if (block && block.type === 'table') showBlockBar(block.id, 'table-bar');
        else if (block && block.type === 'image') showBlockBar(block.id, 'image-bar');
        else hideBlockBars();
        updateActiveWrapper();
        updateToolbarState();
        updateTOC();
        return;
      }
      var caption = e.target.closest && e.target.closest('[data-role="image-caption"]');
      if (caption) {
        S.activeBlockId = caption.dataset.blockId;
        showBlockBar(S.activeBlockId, 'image-bar');
        updateActiveWrapper();
      }
    });

    blocksEl.addEventListener('change', function (e) {
      var target = e.target;
      if (target.dataset && target.dataset.action === 'check-item') {
        var block = findBlock(target.dataset.blockId);
        if (!block) return;
        var item = (block.items || []).filter(function (it) {
          return it.id === target.dataset.itemId;
        })[0];
        if (!item) return;
        item.checked = target.checked;
        rerenderBlock(block.id);
        markDirty();
        commitNow(item.checked ? '完成待辦' : '取消完成待辦');
        updateStatus();
      }
    });

    blocksEl.addEventListener('mouseover', function (e) {
      var wrap = e.target.closest && e.target.closest('[data-role="block"]');
      Object.keys(S.blockEls).forEach(function (id) {
        var w = S.blockEls[id];
        w._hover = wrap === w;
        var handle = w.querySelector('[data-role="block-handle"]');
        if (handle) {
          handle.style.opacity = w._hover || id === S.activeBlockId ? '1' : '0';
        }
      });
    });
    blocksEl.addEventListener('mouseleave', function () {
      Object.keys(S.blockEls).forEach(function (id) {
        var w = S.blockEls[id];
        w._hover = false;
        var handle = w.querySelector('[data-role="block-handle"]');
        if (handle && id !== S.activeBlockId) handle.style.opacity = '0';
      });
    });

    blocksEl.addEventListener('click', function (e) {
      var link = e.target.closest && e.target.closest('a[href]');
      if (link && blocksEl.contains(link)) {
        e.preventDefault();
        var href = link.getAttribute('href');
        if (e.ctrlKey || e.metaKey) {
          window.open(href, '_blank', 'noopener');
          return;
        }
        linkPopover(link, href);
        return;
      }
      var wrap = e.target.closest && e.target.closest('[data-role="block"]');
      if (!wrap) return;
      var blockId = wrap.dataset.blockId;
      var block = findBlock(blockId);
      if (!block) return;
      if (block.type === 'image' || block.type === 'divider' || block.type === 'pagebreak') {
        S.activeBlockId = blockId;
        S.activeItemId = null;
        S.activeCell = null;
        if (block.type === 'image') showBlockBar(blockId, 'image-bar');
        else hideBlockBars();
        updateActiveWrapper();
        updateToolbarState();
      }
    });

    blocksEl.addEventListener('paste', function (e) {
      if (S.readOnly) return;
      var editable = editableAncestor(e.target);
      if (!editable || !e.clipboardData) return;
      var files = e.clipboardData.files;
      if (files && files.length && /^image\//.test(files[0].type || '')) {
        e.preventDefault();
        var reader = new FileReader();
        reader.onload = function () {
          var image = emptyBlock('image', {
            src: String(reader.result || ''), align: 'center', alt: '貼上的圖片'
          });
          insertBlockAfter(S.activeBlockId, image,
            { blockId: image.id, offset: 0 }, '貼上圖片');
          showBlockBar(image.id, 'image-bar');
        };
        reader.readAsDataURL(files[0]);
        return;
      }
      var html = '';
      var text = '';
      try {
        html = e.clipboardData.getData('text/html') || '';
        text = e.clipboardData.getData('text/plain') || '';
      } catch (err) { /* 忽略 */ }
      if (!html && !text) return;
      e.preventDefault();
      var block = findBlock(unitDescFromEditable(editable).blockId);
      if (html && block && block.type !== 'code' &&
          !/<(table|img|h[1-6]|ul|ol|div|p)[\s>]/i.test(html)) {
        var runs = htmlStringToRuns(html);
        if (runs.length && runsText(runs).indexOf('\n') === -1) {
          insertRunsAtCaret(runs, '貼上');
          return;
        }
      }
      if (text) insertPlainTextAtCaret(text, '貼上');
    });

    blocksEl.addEventListener('dragover', function (e) {
      if (!S.dragBlockId) return;
      var wrap = e.target.closest && e.target.closest('[data-role="block"]');
      if (!wrap || wrap.dataset.blockId === S.dragBlockId) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      var rect = wrap.getBoundingClientRect();
      var after = e.clientY > rect.top + rect.height / 2;
      wrap._dropAfter = after;
      clearDropIndicators();
      wrap.style.boxShadow = after
        ? '0 3px 0 0 ' + THEME.accent
        : '0 -3px 0 0 ' + THEME.accent;
    });
    blocksEl.addEventListener('drop', function (e) {
      if (!S.dragBlockId) return;
      var wrap = e.target.closest && e.target.closest('[data-role="block"]');
      clearDropIndicators();
      if (!wrap) return;
      e.preventDefault();
      var targetId = wrap.dataset.blockId;
      if (targetId === S.dragBlockId) return;
      var fromIdx = blockIndex(S.dragBlockId);
      var targetIdx = blockIndex(targetId) + (wrap._dropAfter ? 1 : 0);
      if (fromIdx < targetIdx) targetIdx--;
      var dragId = S.dragBlockId;
      S.dragBlockId = null;
      moveBlockById(dragId, targetIdx);
    });

    /* 點選頁面空白處：聚焦最後一個區塊或新增段落 */
    page.addEventListener('mousedown', function (e) {
      if (e.target === page || e.target === blocksEl) {
        var last = S.doc.blocks[S.doc.blocks.length - 1];
        if (last && BLOCK_META[last.type] && BLOCK_META[last.type].text &&
            !runsText(last.runs)) {
          e.preventDefault();
          focusUnit(last.id, null, null, 0);
        } else if (!S.readOnly) {
          e.preventDefault();
          var para = emptyBlock('paragraph');
          insertBlockAt(S.doc.blocks.length, para,
            { blockId: para.id, offset: 0 }, '新增段落');
        }
      }
    });

    /* 頁首 / 頁尾編輯 */
    function bindHeaderFooter(elm, key, hintText) {
      elm.addEventListener('focus', function () {
        var hint = elm.querySelector('[data-hint]');
        if (hint) elm.textContent = '';
      });
      elm.addEventListener('input', function () {
        S.doc.page[key] = elm.textContent.replace(/\n/g, ' ');
        markDirty();
        scheduleCommit();
      });
      elm.addEventListener('blur', function () {
        commitNow(key === 'headerText' ? '編輯頁首' : '編輯頁尾');
        renderHeaderFooter();
      });
      elm.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          elm.blur();
        }
      });
      elm._hintText = hintText;
    }
    bindHeaderFooter(headerEl, 'headerText', '頁首文字（{標題} {作者} {日期} {頁碼}）');
    bindHeaderFooter(footerEl, 'footerText', '頁尾文字（{標題} {作者} {日期} {頁碼}）');

    function renderHeaderFooter() {
      var pageSetup = S.doc.page || defaultPage();
      headerEl.style.display = pageSetup.showHeader ? 'block' : 'none';
      footerEl.style.display = pageSetup.showFooter ? 'block' : 'none';
      if (document.activeElement !== headerEl) {
        headerEl.textContent = '';
        if (pageSetup.headerText) headerEl.textContent = pageSetup.headerText;
        else {
          var hint = el('span', { color: '#b6bdc8', fontStyle: 'italic' },
            headerEl._hintText, headerEl);
          hint.dataset.hint = '1';
        }
      }
      if (document.activeElement !== footerEl) {
        footerEl.textContent = '';
        if (pageSetup.footerText) footerEl.textContent = pageSetup.footerText;
        else if (!pageSetup.showPageNumber) {
          var hint2 = el('span', { color: '#b6bdc8', fontStyle: 'italic' },
            footerEl._hintText, footerEl);
          hint2.dataset.hint = '1';
        }
      }
      if (S.els.pageNumberEl) {
        S.els.pageNumberEl.style.display =
          pageSetup.showFooter && pageSetup.showPageNumber ? 'block' : 'none';
        S.els.pageNumberEl.textContent = '第 1 頁' +
          (S.pageCount && S.pageCount > 1 ? ' / 共 ' + S.pageCount + ' 頁' : '');
      }
    }
    var pageNumberEl = el('div', {
      position: 'absolute', right: '0', color: '#7a828f', fontSize: '12px',
      zIndex: '2', display: 'none', pointerEvents: 'none'
    }, '', page);
    S.els.pageNumberEl = pageNumberEl;

    /* ---------- 工具列狀態 / 狀態列 / 目錄 ---------- */

    function updateToolbarState() {
      var block = activeBlock();
      if (block) {
        var styleValue = block.type === 'heading'
          ? 'heading:' + clamp(block.level || 1, 1, 6)
          : (STYLE_OPTIONS.some(function (o) { return o.value === block.type; })
              ? block.type : 'paragraph');
        if (S.tb.styleSelect.value !== styleValue) S.tb.styleSelect.value = styleValue;
        ALIGN_OPTIONS.forEach(function (o) {
          if (S.tb.align[o.value]) {
            S.tb.align[o.value]._setActive((block.align || 'left') === o.value);
          }
        });
        S.tb.listUnordered._setActive(block.type === 'list' && block.listKind === 'unordered');
        S.tb.listOrdered._setActive(block.type === 'list' && block.listKind === 'ordered');
        S.tb.listChecklist._setActive(block.type === 'list' && block.listKind === 'checklist');
      }
      var info = getSelectionInfo();
      var markActive = { bold: false, italic: false, underline: false, strike: false, code: false };
      var fontValue = '';
      var sizeValue = '';
      if (info) {
        var unit = findUnit(info.startUnit);
        if (unit) {
          Object.keys(markActive).forEach(function (mark) {
            if (info.collapsed && S.pendingMarks && S.pendingMarks[mark] !== undefined) {
              markActive[mark] = !!S.pendingMarks[mark];
            } else {
              markActive[mark] = markStateInRuns(
                unit.getRuns(), info.startOffset, info.endOffset, mark).all;
            }
          });
          var fontState = markStateInRuns(unit.getRuns(), info.startOffset, info.endOffset, 'font');
          if (fontState.value) fontValue = fontState.value;
          var sizeState = markStateInRuns(unit.getRuns(), info.startOffset, info.endOffset, 'size');
          if (sizeState.value) sizeValue = String(sizeState.value);
          if (info.collapsed && S.pendingMarks) {
            if (S.pendingMarks.font) fontValue = S.pendingMarks.font;
            if (S.pendingMarks.size) sizeValue = String(S.pendingMarks.size);
          }
        }
      }
      S.tb.bold._setActive(markActive.bold);
      S.tb.italic._setActive(markActive.italic);
      S.tb.underline._setActive(markActive.underline);
      S.tb.strike._setActive(markActive.strike);
      S.tb.code._setActive(markActive.code);
      if (document.activeElement !== S.tb.fontSelect) S.tb.fontSelect.value = fontValue;
      if (document.activeElement !== S.tb.sizeSelect) S.tb.sizeSelect.value = sizeValue;
      updateUndoButtons();
      S.tb.sidebarBtn._setActive(S.sidebar);
    }

    function updateStatus() {
      var stats = statsViaOffice(S.doc);
      S.els.statusWords.textContent =
        '字數 ' + fmtNum(stats.words) + ' · 字元 ' + fmtNum(stats.chars) +
        ' · 閱讀約 ' + stats.readingMinutes + ' 分鐘';
      S.els.statusPages.textContent = '頁數約 ' + (S.pageCount || 1) + ' 頁';
      S.els.statusBlocks.textContent = '區塊 ' + stats.blocks +
        ' · 段落 ' + stats.paragraphs + ' · 標題 ' + stats.headings;
      S.els.statusZoom.textContent = '縮放 ' + Math.round(S.zoom * 100) + '%' +
        (S.zoomFit ? '（適合寬度）' : '');
      if (S.tb.zoomLabel) S.tb.zoomLabel.textContent = Math.round(S.zoom * 100) + '%';
      var info = getSelectionInfo();
      if (info && !info.collapsed) {
        var selectedText = '';
        for (var i = info.startIdx; i <= info.endIdx; i++) {
          var unit = info.units[i];
          var text = runsText(unit.getRuns());
          var start = i === info.startIdx ? info.startOffset : 0;
          var end = i === info.endIdx ? info.endOffset : text.length;
          selectedText += text.slice(start, end);
        }
        S.els.statusSelection.textContent =
          '已選取 ' + fmtNum(countWords(selectedText).words) + ' 字';
      } else {
        S.els.statusSelection.textContent = '';
      }
      updateStatusSave();
    }

    function updateTOC() {
      if (!S.els.tocList) return;
      var toc = tocViaOffice(S.doc);
      S.els.tocList.textContent = '';
      if (!toc.length) {
        el('div', { color: THEME.muted, fontSize: '12px', lineHeight: '1.65' },
          '尚無標題。把段落改為標題 1–6 後，目錄會自動出現在這裡。', S.els.tocList);
        return;
      }
      var activeIdx = blockIndex(S.activeBlockId);
      var currentHeadingId = null;
      toc.forEach(function (entry) {
        var entryIdx = blockIndex(entry.blockId);
        if (entryIdx !== -1 && entryIdx <= activeIdx) currentHeadingId = entry.blockId;
      });
      toc.forEach(function (entry) {
        var isCurrent = entry.blockId === currentHeadingId;
        var row = el('div', {
          padding: '4px 8px', borderRadius: '6px', cursor: 'pointer',
          marginLeft: ((entry.level - 1) * 13) + 'px',
          fontSize: entry.level === 1 ? '13px' : '12.5px',
          fontWeight: entry.level <= 2 || isCurrent ? '600' : '400',
          color: isCurrent ? THEME.accent : THEME.text,
          background: isCurrent ? THEME.accentSoft : 'transparent',
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
        }, entry.text, S.els.tocList);
        row.title = entry.text;
        row.addEventListener('mouseenter', function () {
          if (!isCurrent) row.style.background = THEME.hover;
        });
        row.addEventListener('mouseleave', function () {
          row.style.background = isCurrent ? THEME.accentSoft : 'transparent';
        });
        row.addEventListener('click', function () {
          var wrap = S.blockEls[entry.blockId];
          if (wrap && wrap.scrollIntoView) {
            try { wrap.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
            catch (e) { wrap.scrollIntoView(); }
          }
          var units = allUnits().filter(function (u) { return u.blockId === entry.blockId; });
          if (units.length) {
            focusUnit(entry.blockId, units[0].itemId, units[0].cell, 0);
          }
          if (wrap) {
            var prevBg = wrap.style.background;
            wrap.style.background = 'rgba(249,168,37,.28)';
            setTimeout(function () {
              wrap.style.background = prevBg;
              updateActiveWrapper();
            }, 650);
          }
        });
      });
    }

    var onSelectionChange = debounce(function () {
      if (S.destroyed) return;
      var info = rememberSelection();
      if (info) {
        S.activeBlockId = info.startUnit.blockId;
        S.activeItemId = info.startUnit.itemId;
        updateActiveWrapper();
      }
      updateToolbarState();
      updateStatus();
    }, 60);
    document.addEventListener('selectionchange', onSelectionChange);

    /* ================================================================
       頁面版式、縮放、分頁參考線、檢視模式
       ================================================================ */

    function pageDimensionsPx() {
      var pageSetup = S.doc.page || defaultPage();
      var size = PAGE_SIZES[pageSetup.size] || PAGE_SIZES.A4;
      var landscape = pageSetup.orientation === 'landscape';
      return {
        width: (landscape ? size.h : size.w) * MM_TO_PX,
        height: (landscape ? size.w : size.h) * MM_TO_PX,
        marginTop: pageSetup.marginTop * 10 * MM_TO_PX,
        marginBottom: pageSetup.marginBottom * 10 * MM_TO_PX,
        marginLeft: pageSetup.marginLeft * 10 * MM_TO_PX,
        marginRight: pageSetup.marginRight * 10 * MM_TO_PX
      };
    }

    function applyPageSetup() {
      var dims = pageDimensionsPx();
      css(page, {
        width: dims.width + 'px',
        minHeight: dims.height + 'px',
        paddingTop: dims.marginTop + 'px',
        paddingBottom: dims.marginBottom + 'px',
        paddingLeft: dims.marginLeft + 'px',
        paddingRight: dims.marginRight + 'px',
        transform: 'scale(' + S.zoom + ')'
      });
      css(pageSizer, {
        width: (dims.width * S.zoom) + 'px',
        height: (Math.max(dims.height, page.offsetHeight || dims.height) * S.zoom) + 'px'
      });
      if (S.els.pageNumberEl) {
        S.els.pageNumberEl.style.bottom = Math.max(10, dims.marginBottom / 2 - 8) + 'px';
        S.els.pageNumberEl.style.right = dims.marginRight + 'px';
      }
      renderHeaderFooter();
      updateGuides();
    }

    var scheduleGuides = debounce(function () {
      if (S.destroyed) return;
      var dims = pageDimensionsPx();
      css(pageSizer, {
        width: (dims.width * S.zoom) + 'px',
        height: (Math.max(dims.height, page.offsetHeight || dims.height) * S.zoom) + 'px'
      });
      updateGuides();
      if (S.els.statusPages) {
        S.els.statusPages.textContent = '頁數約 ' + (S.pageCount || 1) + ' 頁';
      }
      renderHeaderFooter();
    }, 260);

    function updateGuides() {
      var dims = pageDimensionsPx();
      var contentHeight = (blocksEl.offsetHeight || 0) +
        (headerEl.style.display !== 'none' ? (headerEl.offsetHeight || 0) + 16 : 0) +
        (footerEl.style.display !== 'none' ? (footerEl.offsetHeight || 0) + 20 : 0) + 46;
      var pageContentHeight = Math.max(120, dims.height - dims.marginTop - dims.marginBottom);
      var estimated = Math.max(1, Math.ceil(contentHeight / pageContentHeight));
      var breaks = S.doc.blocks.filter(function (b) { return b.type === 'pagebreak'; }).length;
      S.pageCount = Math.max(estimated, breaks + 1);
      guidesLayer.textContent = '';
      if (!S.guides) return;
      for (var i = 1; i < S.pageCount; i++) {
        var y = dims.marginTop + i * pageContentHeight;
        var line = el('div', {
          position: 'absolute', left: '0', right: '0', top: y + 'px',
          borderTop: '1.5px dashed rgba(21,101,192,.45)'
        }, null, guidesLayer);
        el('span', {
          position: 'absolute', right: '10px', top: '-19px', fontSize: '10.5px',
          color: 'rgba(21,101,192,.75)', background: 'rgba(227,242,253,.9)',
          padding: '1px 7px', borderRadius: '999px'
        }, '第 ' + (i + 1) + ' 頁', line);
      }
    }

    function setZoom(zoom, fit) {
      S.zoomFit = !!fit;
      if (fit) {
        var dims = pageDimensionsPx();
        var available = (scrollWrap.clientWidth || 900) - 52;
        S.zoom = clamp(available / dims.width, 0.4, 2.5);
      } else {
        S.zoom = clamp(Math.round(zoom * 100) / 100, 0.4, 2.5);
      }
      savePrefs();
      applyPageSetup();
      scheduleGuides();
      updateStatus();
    }

    function applyChromeVisibility() {
      sidebar.style.display = S.sidebar && !S.focusMode ? 'block' : 'none';
      var chromeDisplay = S.focusMode ? 'none' : 'flex';
      titleBar.style.display = chromeDisplay;
      menuBar.style.display = chromeDisplay;
      toolbar.style.display = chromeDisplay;
      statusBar.style.display = chromeDisplay;
      if (S.focusMode && S.find.open) findBar.style.display = 'none';
      else if (S.find.open) findBar.style.display = 'flex';
      focusExit.style.display = S.focusMode ? 'block' : 'none';
      scrollWrap.style.paddingTop = S.focusMode ? '44px' : '26px';
      if (S.zoomFit) setZoom(S.zoom, true);
      else scheduleGuides();
      updateToolbarState();
    }

    function setReadOnly(readOnly) {
      S.readOnly = !!readOnly;
      titleInput.readOnly = S.readOnly;
      authorInput.readOnly = S.readOnly;
      headerEl.contentEditable = S.readOnly ? 'false' : 'true';
      footerEl.contentEditable = S.readOnly ? 'false' : 'true';
      renderAll();
      notify(S.readOnly ? '閱讀模式' : '編輯模式',
        S.readOnly ? '文件已鎖定為唯讀，可在「檢視」選單切換回來。' : '可以繼續編輯文件。');
    }

    function applySpellcheck() {
      blocksEl.querySelectorAll('[data-role="editable"]').forEach(function (elm) {
        elm.spellcheck = S.spellcheck;
      });
    }

    function renderTokens(text, pageNumber) {
      var d = new Date();
      return String(text || '')
        .replace(/\{標題\}|\{title\}/gi, S.doc.title || '')
        .replace(/\{作者\}|\{author\}/gi, S.doc.author || '')
        .replace(/\{日期\}|\{date\}/gi,
          d.getFullYear() + '/' + pad2(d.getMonth() + 1) + '/' + pad2(d.getDate()))
        .replace(/\{頁碼\}|\{page\}/gi, String(pageNumber || 1));
    }

    /* ================================================================
       尋找與取代
       ================================================================ */

    function buildFindRegex() {
      var query = S.find.query;
      if (!query) return null;
      var source = S.find.regex
        ? query
        : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (S.find.wholeWord && !S.find.regex) {
        source = '(?<![A-Za-z0-9_])' + source + '(?![A-Za-z0-9_])';
      }
      try {
        return new RegExp(source, S.find.caseSensitive ? 'g' : 'gi');
      } catch (e) {
        return null;
      }
    }

    function collectMatches() {
      var regex = buildFindRegex();
      var matches = [];
      if (!regex) return matches;
      allUnits().forEach(function (unit) {
        var text = runsText(unit.getRuns());
        regex.lastIndex = 0;
        var m;
        var guard = 0;
        while ((m = regex.exec(text)) !== null && guard < 5000) {
          guard++;
          if (m[0].length === 0) { regex.lastIndex++; continue; }
          matches.push({
            blockId: unit.blockId, itemId: unit.itemId, cell: unit.cell,
            start: m.index, end: m.index + m[0].length, text: m[0]
          });
        }
      });
      return matches;
    }

    function refreshMatches(jumpToFirst) {
      S.find.matches = collectMatches();
      if (!S.find.query) {
        S.find.current = -1;
        findCount.textContent = '';
        return;
      }
      if (!S.find.matches.length) {
        S.find.current = -1;
        findCount.textContent = buildFindRegex() ? '找不到符合處' : '正規表示式不合法';
        findCount.style.color = THEME.danger;
        return;
      }
      findCount.style.color = THEME.muted;
      if (jumpToFirst || S.find.current >= S.find.matches.length) {
        S.find.current = 0;
      }
      if (S.find.current < 0) S.find.current = 0;
      showCurrentMatch(false);
    }

    function showCurrentMatch(scroll) {
      var match = S.find.matches[S.find.current];
      if (!match) {
        findCount.textContent = S.find.query ? '找不到符合處' : '';
        return;
      }
      findCount.textContent = '第 ' + (S.find.current + 1) + ' / ' +
        S.find.matches.length + ' 處';
      focusUnit(match.blockId, match.itemId, match.cell, match.start, match.end);
      var wrap = S.blockEls[match.blockId];
      if (wrap && wrap.scrollIntoView && scroll !== false) {
        try { wrap.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
        catch (e) { wrap.scrollIntoView(); }
      }
      updateStatus();
    }

    function gotoMatch(delta) {
      if (!S.find.matches.length) {
        refreshMatches(true);
        return;
      }
      S.find.current = (S.find.current + delta + S.find.matches.length) % S.find.matches.length;
      showCurrentMatch(true);
    }

    function openFind(withReplace) {
      S.find.open = true;
      findBar.style.display = 'flex';
      replaceWrap.style.display = withReplace ? 'flex' : 'none';
      var info = getSelectionInfo();
      if (info && !info.collapsed) {
        var unit = findUnit(info.startUnit);
        if (unit && unitKey(info.startUnit) === unitKey(info.endUnit)) {
          var selected = runsText(unit.getRuns()).slice(info.startOffset, info.endOffset);
          if (selected && selected.indexOf('\n') === -1) {
            findInput.value = selected;
            S.find.query = selected;
          }
        }
      }
      refreshMatches(true);
      setTimeout(function () {
        findInput.focus();
        findInput.select();
      }, 30);
    }

    function closeFind() {
      S.find.open = false;
      findBar.style.display = 'none';
      restoreSelectionFocus();
    }

    function replacementRunsFor(unit, match, replacement) {
      var slice = sliceRuns(unit.getRuns(), match.start, Math.min(match.start + 1, match.end));
      var marks = {};
      if (slice.length) {
        marks = clone(slice[0]);
        delete marks.text;
      }
      return replacement ? [Object.assign({ text: replacement }, marks)] : [];
    }

    function replaceCurrent() {
      if (S.readOnly) return;
      flushCommit();
      if (!S.find.matches.length) { refreshMatches(true); return; }
      var match = S.find.matches[S.find.current];
      if (!match) return;
      var unit = findUnit(match);
      if (!unit) return;
      var replacement = replaceInput.value;
      S.find.replacement = replacement;
      unit.setRuns(replaceRangeInRuns(unit.getRuns(), match.start, match.end,
        replacementRunsFor(unit, match, replacement)));
      rerenderBlock(match.blockId);
      markDirty();
      commitNow('取代');
      var keepIndex = S.find.current;
      S.find.matches = collectMatches();
      if (S.find.matches.length) {
        S.find.current = clamp(keepIndex, 0, S.find.matches.length - 1);
        showCurrentMatch(true);
      } else {
        S.find.current = -1;
        findCount.textContent = '已全部取代';
        focusUnit(match.blockId, match.itemId, match.cell, match.start + replacement.length);
      }
      updateStatus();
    }

    function replaceAll() {
      if (S.readOnly) return;
      flushCommit();
      var matches = collectMatches();
      if (!matches.length) {
        notify('找不到符合處', '沒有可取代的內容。');
        return;
      }
      var replacement = replaceInput.value;
      S.find.replacement = replacement;
      var affected = [];
      /* 由後往前取代，避免位移影響前面的符合處 */
      matches.slice().reverse().forEach(function (match) {
        var unit = findUnit(match);
        if (!unit) return;
        unit.setRuns(replaceRangeInRuns(unit.getRuns(), match.start, match.end,
          replacementRunsFor(unit, match, replacement)));
        if (affected.indexOf(match.blockId) === -1) affected.push(match.blockId);
      });
      affected.forEach(rerenderBlock);
      markDirty();
      commitNow('全部取代');
      S.find.matches = collectMatches();
      S.find.current = S.find.matches.length ? 0 : -1;
      findCount.textContent = '已取代 ' + matches.length + ' 處';
      notify('取代完成', '共取代 ' + matches.length + ' 處。');
      updateStatus();
      updateTOC();
    }

    /* ================================================================
       連結與圖片對話框
       ================================================================ */

    function findLinkRanges(unit, href) {
      var ranges = [];
      var pos = 0;
      var current = null;
      (unit.getRuns() || []).forEach(function (run) {
        if (run.link === href) {
          if (current && current.end === pos) current.end = pos + run.text.length;
          else {
            current = { start: pos, end: pos + run.text.length };
            ranges.push(current);
          }
        } else current = null;
        pos += run.text.length;
      });
      return ranges;
    }

    function normalizeUrl(url) {
      var trimmed = String(url || '').trim();
      if (!trimmed) return '';
      if (/^(https?:\/\/|mailto:|tel:|#|\/)/i.test(trimmed)) return trimmed;
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return 'mailto:' + trimmed;
      return 'https://' + trimmed;
    }

    function linkDialog(existingHref) {
      if (S.readOnly) return;
      rememberSelection();
      var info = getSelectionInfo();
      var selectedText = '';
      var currentHref = existingHref || '';
      if (info) {
        var unit = findUnit(info.startUnit);
        if (unit) {
          var text = runsText(unit.getRuns());
          if (!info.collapsed && unitKey(info.startUnit) === unitKey(info.endUnit)) {
            selectedText = text.slice(info.startOffset, info.endOffset);
          }
          if (!currentHref) {
            var state = markStateInRuns(unit.getRuns(), info.startOffset, info.endOffset, 'link');
            if (state.value) currentHref = state.value;
          }
        }
      }
      modal(currentHref ? '編輯連結' : '插入連結', function (body, close) {
        mkLabel(body, '連結網址');
        var urlInput = mkInput(body, 'https://example.com 或 someone@example.com');
        urlInput.value = currentHref;
        mkLabel(body, '顯示文字');
        var textInput = mkInput(body, '連結文字（留空則使用網址）');
        textInput.value = selectedText;
        var error = el('div', { color: THEME.danger, fontSize: '12px', marginTop: '7px' }, '', body);
        var row = el('div', {
          display: 'flex', justifyContent: 'flex-end', gap: '9px', marginTop: '18px'
        }, null, body);
        if (currentHref) {
          var removeBtn = ghostBtn(row, '移除連結', function () {
            close();
            restoreSelectionFocus();
            applyMarkValue('link', false);
          });
          removeBtn.style.color = THEME.danger;
          el('div', { flex: '1 1 auto' }, null, row);
        }
        ghostBtn(row, '取消', close);
        primaryBtn(row, currentHref ? '儲存' : '插入', function () {
          var href = normalizeUrl(urlInput.value);
          if (!href) {
            error.textContent = '請輸入連結網址。';
            urlInput.focus();
            return;
          }
          var label = textInput.value.trim() || href;
          close();
          restoreSelectionFocus();
          var selInfo = getSelectionInfo();
          if (selInfo && !selInfo.collapsed &&
              unitKey(selInfo.startUnit) === unitKey(selInfo.endUnit)) {
            var selUnit = findUnit(selInfo.startUnit);
            var original = selUnit
              ? runsText(selUnit.getRuns()).slice(selInfo.startOffset, selInfo.endOffset) : '';
            if (label !== original) {
              applyToSelection(function (runs, start, end) {
                return replaceRangeInRuns(runs, start, end, [{ text: label, link: href }]);
              }, '連結', { newEndOffset: selInfo.startOffset + label.length });
            } else {
              applyMarkValue('link', href);
            }
          } else {
            insertRunsAtCaret([{ text: label, link: href }], '插入連結');
          }
        });
        urlInput.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') {
            e.preventDefault();
            textInput.focus();
          }
        });
      }, { width: 480 });
    }

    function linkPopover(anchor, href) {
      var editable = editableAncestor(anchor);
      var desc = editable ? unitDescFromEditable(editable) : null;
      popover(anchor, 300, function (pop, close) {
        el('div', { fontWeight: '700', marginBottom: '5px' }, '🔗 連結', pop);
        el('div', {
          color: THEME.accent, fontSize: '12.5px', wordBreak: 'break-all',
          marginBottom: '11px', lineHeight: '1.5'
        }, href, pop);
        var row = el('div', { display: 'flex', gap: '7px', flexWrap: 'wrap' }, null, pop);
        primaryBtn(row, '開啟', function () {
          close();
          window.open(href, '_blank', 'noopener');
        });
        ghostBtn(row, '編輯', function () {
          close();
          if (desc) {
            var unit = findUnit(desc);
            var ranges = unit ? findLinkRanges(unit, href) : [];
            if (ranges.length) {
              focusUnit(desc.blockId, desc.itemId, desc.cell, ranges[0].start, ranges[0].end);
            }
          }
          linkDialog(href);
        });
        var removeBtn = ghostBtn(row, '移除連結', function () {
          close();
          if (!desc) return;
          var unit = findUnit(desc);
          if (!unit) return;
          var ranges = findLinkRanges(unit, href);
          ranges.slice().reverse().forEach(function (range) {
            unit.setRuns(applyMarkToRuns(unit.getRuns(), range.start, range.end, 'link', false));
          });
          rerenderBlock(desc.blockId);
          markDirty();
          commitNow('移除連結');
          if (ranges.length) focusUnit(desc.blockId, desc.itemId, desc.cell, ranges[0].start);
        });
        removeBtn.style.color = THEME.danger;
        el('div', { color: THEME.muted, fontSize: '11.5px', marginTop: '10px' },
          '提示：Ctrl / ⌘ + 點選可直接開啟連結。', pop);
      });
    }

    function imageDialog(atEnd, existingBlock) {
      if (S.readOnly) return;
      var selectedEmoji = existingBlock && existingBlock.src &&
        existingBlock.src.indexOf('emoji:') === 0 ? existingBlock.src.slice(6) : '';
      modal(existingBlock ? '更換圖片' : '插入圖片', function (body, close) {
        mkLabel(body, '圖片網址（URL）');
        var urlInput = mkInput(body, 'https://…（或在下方選表情圖片）');
        if (existingBlock && existingBlock.src && !selectedEmoji) urlInput.value = existingBlock.src;
        mkLabel(body, '或選擇表情圖片');
        var emojiGrid = el('div', {
          display: 'grid', gridTemplateColumns: 'repeat(10,1fr)', gap: '4px'
        }, null, body);
        var emojiButtons = [];
        EMOJI_SET.slice(0, 40).forEach(function (emoji) {
          var b = mkBtn(emojiGrid, emoji, emoji, function () {
            selectedEmoji = selectedEmoji === emoji ? '' : emoji;
            if (selectedEmoji) urlInput.value = '';
            emojiButtons.forEach(function (entry) {
              entry.el._setActive(entry.emoji === selectedEmoji);
            });
            updatePreview();
          }, { keepSelection: false, padding: '6px 0', fontSize: '19px' });
          b.style.textAlign = 'center';
          if (emoji === selectedEmoji) b._setActive(true);
          emojiButtons.push({ el: b, emoji: emoji });
        });
        urlInput.addEventListener('input', function () {
          if (urlInput.value.trim()) {
            selectedEmoji = '';
            emojiButtons.forEach(function (entry) { entry.el._setActive(false); });
          }
          updatePreview();
        });
        mkLabel(body, '本機圖片檔案');
        var fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = 'image/*';
        css(fileInput, { fontSize: '12.5px', fontFamily: 'inherit' });
        body.appendChild(fileInput);
        var fileDataUrl = '';
        fileInput.addEventListener('change', function () {
          var file = fileInput.files && fileInput.files[0];
          if (!file) return;
          var reader = new FileReader();
          reader.onload = function () {
            fileDataUrl = String(reader.result || '');
            urlInput.value = '';
            selectedEmoji = '';
            updatePreview();
          };
          reader.readAsDataURL(file);
        });
        mkLabel(body, '替代文字（alt）');
        var altInput = mkInput(body, '描述這張圖片，方便無障礙閱讀');
        if (existingBlock) altInput.value = existingBlock.alt || '';
        mkLabel(body, '圖片說明（caption）');
        var captionInput = mkInput(body, '顯示在圖片下方的說明');
        if (existingBlock) captionInput.value = existingBlock.caption || '';
        var widthRow = el('div', {
          display: 'flex', alignItems: 'center', gap: '10px', marginTop: '14px'
        }, null, body);
        el('span', { fontSize: '12px', color: THEME.muted, fontWeight: '600' }, '寬度', widthRow);
        var widthRange = document.createElement('input');
        widthRange.type = 'range';
        widthRange.min = '10';
        widthRange.max = '100';
        widthRange.value = String(existingBlock ? existingBlock.widthPct || 80 : 80);
        widthRange.style.flex = '1 1 auto';
        widthRow.appendChild(widthRange);
        var widthLabel = el('span', { minWidth: '42px', color: THEME.muted },
          widthRange.value + '%', widthRow);
        widthRange.addEventListener('input', function () {
          widthLabel.textContent = widthRange.value + '%';
        });
        mkLabel(body, '預覽');
        var preview = el('div', {
          border: '1px dashed ' + THEME.border, borderRadius: '10px', padding: '14px',
          textAlign: 'center', minHeight: '74px', color: THEME.muted, background: '#fafbfc'
        }, '尚未選擇圖片', body);
        function updatePreview() {
          preview.textContent = '';
          if (selectedEmoji) {
            el('div', { fontSize: '58px', lineHeight: '1.25' }, selectedEmoji, preview);
          } else if (fileDataUrl || urlInput.value.trim()) {
            var img = document.createElement('img');
            img.src = fileDataUrl || urlInput.value.trim();
            css(img, { maxWidth: '100%', maxHeight: '190px', borderRadius: '7px' });
            img.addEventListener('error', function () {
              preview.textContent = '⚠️ 圖片載入失敗，請確認網址。';
            });
            preview.appendChild(img);
          } else {
            preview.textContent = '尚未選擇圖片';
          }
        }
        updatePreview();
        var error = el('div', { color: THEME.danger, fontSize: '12px', marginTop: '8px' }, '', body);
        var row = el('div', {
          display: 'flex', justifyContent: 'flex-end', gap: '9px', marginTop: '16px'
        }, null, body);
        ghostBtn(row, '取消', close);
        primaryBtn(row, existingBlock ? '套用' : '插入圖片', function () {
          var src = fileDataUrl || (selectedEmoji ? 'emoji:' + selectedEmoji : urlInput.value.trim());
          if (!src) {
            error.textContent = '請輸入圖片網址、選擇表情圖片，或上傳本機檔案。';
            return;
          }
          close();
          if (existingBlock) {
            existingBlock.src = src;
            existingBlock.alt = altInput.value;
            existingBlock.caption = captionInput.value;
            existingBlock.widthPct = Number(widthRange.value);
            rerenderBlock(existingBlock.id);
            markDirty();
            commitNow('更換圖片');
            S.activeBlockId = existingBlock.id;
            showBlockBar(existingBlock.id, 'image-bar');
            updateActiveWrapper();
          } else {
            var image = emptyBlock('image', {
              src: src, alt: altInput.value, caption: captionInput.value,
              widthPct: Number(widthRange.value), align: 'center'
            });
            if (atEnd || !S.activeBlockId) {
              insertBlockAt(S.doc.blocks.length, image,
                { blockId: image.id, offset: 0 }, '插入圖片');
            } else {
              insertBlockAfter(S.activeBlockId, image,
                { blockId: image.id, offset: 0 }, '插入圖片');
            }
            showBlockBar(image.id, 'image-bar');
          }
        });
      }, { width: 560 });
    }

    /* ================================================================
       檔案操作：VFS 開啟 / 儲存 / 匯出 / 匯入
       ================================================================ */

    function normalizePath(path) {
      var p = String(path || '').trim();
      if (p === '~') return '/home/user';
      if (p.indexOf('~/') === 0) return '/home/user/' + p.slice(2);
      if (p && p.charAt(0) !== '/') return DEFAULT_DIR + '/' + p;
      return p.replace(/\/+$/, '') || '/';
    }
    function dirnameOf(path) {
      var idx = path.lastIndexOf('/');
      return idx <= 0 ? '/' : path.slice(0, idx);
    }
    function basenameOf(path) {
      return path.split('/').pop() || path;
    }
    function extOf(path) {
      var base = basenameOf(path);
      var dot = base.lastIndexOf('.');
      return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
    }
    function fsReady() {
      return !!(KOS.fs && typeof KOS.fs.read === 'function' &&
        typeof KOS.fs.write === 'function');
    }
    function readFile(path) {
      if (!fsReady()) throw new Error('虛擬檔案系統尚未就緒');
      return KOS.fs.read(normalizePath(path));
    }
    function writeFile(path, content) {
      if (!fsReady()) throw new Error('虛擬檔案系統尚未就緒');
      var abs = normalizePath(path);
      ensureParentDir(abs);
      return KOS.fs.write(abs, content);
    }
    function fileExists(path) {
      try {
        return !!(KOS.fs && typeof KOS.fs.exists === 'function' &&
          KOS.fs.exists(normalizePath(path)));
      } catch (e) { return false; }
    }
    function ensureParentDir(path) {
      var dir = dirnameOf(normalizePath(path));
      if (!KOS.fs || typeof KOS.fs.mkdir !== 'function') return;
      try {
        if (typeof KOS.fs.exists === 'function' && KOS.fs.exists(dir)) return;
        KOS.fs.mkdir(dir, true);
      } catch (e) { /* 已存在或無法建立時交給 write 報錯 */ }
    }
    function listDirectory(path) {
      if (!KOS.fs || typeof KOS.fs.list !== 'function') return [];
      try {
        return KOS.fs.list(normalizePath(path)) || [];
      } catch (e) {
        return [];
      }
    }
    function safeFileName(name) {
      return String(name || '未命名文件')
        .replace(/[\\/:*?"<>|]/g, '-').trim() || '未命名文件';
    }

    function openPath(path) {
      var abs = normalizePath(path);
      var content;
      try {
        content = readFile(abs);
      } catch (e) {
        notify('開啟失敗', '無法讀取 ' + abs + '：' + e.message, '⚠️');
        return false;
      }
      var ext = extOf(abs);
      var titleFromFile = basenameOf(abs).replace(/\.[^.]+$/, '');
      var doc;
      if (ext === 'md' || ext === 'markdown') {
        doc = fromMarkdownViaOffice(content, titleFromFile);
      } else if (ext === 'txt') {
        doc = normalizeDoc({
          title: titleFromFile,
          blocks: String(content).split(/\n{2,}/).map(function (para) {
            return emptyBlock('paragraph', { runs: para ? [{ text: para }] : [] });
          })
        });
      } else {
        doc = deserializeViaOffice(content);
        if (!doc) {
          doc = fromMarkdownViaOffice(content, titleFromFile);
          notify('格式提示', '檔案不是標準 .kdoc，已嘗試以 Markdown / 純文字開啟。', 'ℹ️');
        }
      }
      setDoc(doc, abs, { dirty: false });
      focusFirstBlock();
      notify('已開啟文件', abs);
      return true;
    }

    function guardUnsaved(actionLabel) {
      if (!S.dirty) return Promise.resolve(true);
      return new Promise(function (resolve) {
        modal('未儲存的變更', function (body, close) {
          el('div', { lineHeight: '1.65', padding: '4px 0' },
            '「' + (S.doc.title || '未命名文件') + '」有尚未儲存的變更。' +
            (actionLabel ? '在' + actionLabel + '之前，要先儲存嗎？' : '要先儲存嗎？'), body);
          var row = el('div', {
            display: 'flex', justifyContent: 'flex-end', gap: '9px', marginTop: '18px',
            flexWrap: 'wrap'
          }, null, body);
          ghostBtn(row, '取消', function () { close(); resolve(false); });
          var discardBtn = ghostBtn(row, '不儲存，繼續', function () {
            close();
            resolve(true);
          });
          discardBtn.style.color = THEME.danger;
          primaryBtn(row, '儲存後繼續', function () {
            close();
            saveDocument(false, function (saved) { resolve(!!saved); });
          });
        }, { width: 460, onClose: function () { resolve(false); } });
      });
    }

    function openPathWithGuard(path) {
      if (normalizePath(path) === S.path && !S.dirty) {
        notify('已開啟', '這份文件目前正在編輯中。');
        return;
      }
      guardUnsaved('開啟其他文件').then(function (proceed) {
        if (proceed) openPath(path);
      });
    }

    function saveToPath(path, done) {
      var abs = normalizePath(path);
      if (!/\.kdoc$/i.test(abs)) abs += '.kdoc';
      try {
        S.doc.updatedAt = Date.now();
        writeFile(abs, serializeViaOffice(S.doc));
      } catch (e) {
        notify('儲存失敗', '無法寫入 ' + abs + '：' + e.message, '⚠️');
        if (done) done(false);
        return false;
      }
      S.path = abs;
      S.savedFingerprint = fingerprint(S.doc);
      S.dirty = false;
      pushRecent(abs, S.doc.title);
      updateWindowTitle();
      updateStatusSave();
      syncSidebarInfo();
      scheduleAutosave();
      notify('已儲存', abs);
      if (done) done(true);
      return true;
    }

    function saveDocument(forceDialog, done) {
      if (S.path && !forceDialog) {
        saveToPath(S.path, done);
        return;
      }
      saveDialog(done);
    }

    function fileListInto(container, dir, extensions, onPick) {
      container.textContent = '';
      var entries = listDirectory(dir).filter(function (entry) {
        if (entry.type === 'dir') return false;
        if (!extensions) return true;
        return extensions.indexOf(extOf(entry.name)) !== -1;
      });
      if (!entries.length) {
        el('div', { color: THEME.muted, fontSize: '12.5px', padding: '10px 4px', lineHeight: '1.6' },
          dir + ' 裡還沒有符合的檔案。', container);
        return;
      }
      entries.forEach(function (entry) {
        var entryPath = entry.path || (dir.replace(/\/$/, '') + '/' + entry.name);
        var row = el('div', {
          display: 'flex', alignItems: 'center', gap: '9px', padding: '7px 10px',
          borderRadius: '8px', cursor: 'pointer'
        }, null, container);
        el('span', {}, extOf(entry.name) === 'kdoc' ? '📝' : '📄', row);
        var texts = el('div', { flex: '1 1 auto', minWidth: '0' }, null, row);
        el('div', {
          fontWeight: '600', fontSize: '13px', overflow: 'hidden',
          textOverflow: 'ellipsis', whiteSpace: 'nowrap'
        }, entry.name, texts);
        el('div', { fontSize: '11.5px', color: THEME.muted },
          entryPath + (entry.mtime ? ' · ' + fmtDateTime(entry.mtime) : ''), texts);
        row.addEventListener('mouseenter', function () { row.style.background = THEME.hover; });
        row.addEventListener('mouseleave', function () { row.style.background = 'transparent'; });
        row.addEventListener('click', function () { onPick(entryPath, entry); });
      });
    }

    function openDialog() {
      modal('開啟文件', function (body, close) {
        mkLabel(body, '檔案路徑（.kdoc / .md / .txt）');
        var pathRow = el('div', { display: 'flex', gap: '8px' }, null, body);
        var pathInput = mkInput(pathRow, DEFAULT_DIR + '/文件.kdoc');
        pathInput.value = DEFAULT_DIR + '/';
        primaryBtn(pathRow, '開啟', function () {
          var path = pathInput.value.trim();
          if (!path || path.endsWith('/')) return;
          close();
          openPathWithGuard(path);
        });
        pathInput.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') {
            e.preventDefault();
            var path = pathInput.value.trim();
            if (path && !path.endsWith('/')) {
              close();
              openPathWithGuard(path);
            }
          }
        });
        mkLabel(body, DEFAULT_DIR + ' 中的文件');
        var list = el('div', {
          border: '1px solid ' + THEME.border, borderRadius: '10px',
          maxHeight: '240px', overflowY: 'auto', padding: '5px'
        }, null, body);
        fileListInto(list, DEFAULT_DIR, ['kdoc', 'md', 'markdown', 'txt', 'json'],
          function (path) {
            close();
            openPathWithGuard(path);
          });
        var recent = loadRecent();
        if (recent.length) {
          mkLabel(body, '最近文件');
          var recentWrap = el('div', {
            border: '1px solid ' + THEME.border, borderRadius: '10px',
            maxHeight: '170px', overflowY: 'auto', padding: '5px'
          }, null, body);
          recent.forEach(function (entry) {
            var row = el('div', {
              display: 'flex', alignItems: 'center', gap: '9px', padding: '7px 10px',
              borderRadius: '8px', cursor: 'pointer'
            }, null, recentWrap);
            el('span', {}, '📝', row);
            var texts = el('div', { flex: '1 1 auto', minWidth: '0' }, null, row);
            el('div', { fontWeight: '600', fontSize: '13px' }, entry.title, texts);
            el('div', { fontSize: '11.5px', color: THEME.muted }, entry.path, texts);
            row.addEventListener('mouseenter', function () { row.style.background = THEME.hover; });
            row.addEventListener('mouseleave', function () { row.style.background = 'transparent'; });
            row.addEventListener('click', function () {
              close();
              openPathWithGuard(entry.path);
            });
          });
        }
        mkLabel(body, '或從本機開啟檔案');
        var fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = '.kdoc,.md,.markdown,.txt,.json';
        css(fileInput, { fontSize: '12.5px', fontFamily: 'inherit' });
        body.appendChild(fileInput);
        fileInput.addEventListener('change', function () {
          var file = fileInput.files && fileInput.files[0];
          if (!file) return;
          var reader = new FileReader();
          reader.onload = function () {
            var content = String(reader.result || '');
            var ext = extOf(file.name);
            var title = file.name.replace(/\.[^.]+$/, '');
            close();
            guardUnsaved('開啟本機檔案').then(function (proceed) {
              if (!proceed) return;
              var doc = ext === 'md' || ext === 'markdown'
                ? fromMarkdownViaOffice(content, title)
                : (deserializeViaOffice(content) || fromMarkdownViaOffice(content, title));
              setDoc(doc, null, { dirty: true });
              focusFirstBlock();
              notify('已開啟本機檔案', file.name + '（尚未儲存至虛擬檔案系統）');
            });
          };
          reader.readAsText(file);
        });
        var row = el('div', {
          display: 'flex', justifyContent: 'flex-end', marginTop: '18px'
        }, null, body);
        ghostBtn(row, '取消', close);
      }, { width: 580 });
    }

    function saveDialog(done) {
      var finished = false;
      function finish(saved) {
        if (!finished) {
          finished = true;
          if (done) done(saved);
        }
      }
      modal('儲存文件', function (body, close) {
        mkLabel(body, '儲存資料夾');
        var dirInput = mkInput(body, DEFAULT_DIR);
        dirInput.value = S.path ? dirnameOf(S.path) : DEFAULT_DIR;
        mkLabel(body, '檔案名稱');
        var nameInput = mkInput(body, '文件名稱.kdoc');
        nameInput.value = S.path
          ? basenameOf(S.path)
          : safeFileName(S.doc.title) + '.kdoc';
        var warn = el('div', { color: '#e65100', fontSize: '12px', marginTop: '7px' }, '', body);
        function refreshWarn() {
          var target = normalizePath(dirInput.value.replace(/\/$/, '') + '/' + nameInput.value);
          if (!/\.kdoc$/i.test(target)) target += '.kdoc';
          warn.textContent = fileExists(target) && target !== S.path
            ? '⚠️ ' + target + ' 已存在，儲存將會覆寫它。' : '';
        }
        dirInput.addEventListener('input', refreshWarn);
        nameInput.addEventListener('input', refreshWarn);
        refreshWarn();
        mkLabel(body, '資料夾中的現有文件（點選可覆寫）');
        var list = el('div', {
          border: '1px solid ' + THEME.border, borderRadius: '10px',
          maxHeight: '190px', overflowY: 'auto', padding: '5px'
        }, null, body);
        function refreshList() {
          fileListInto(list, normalizePath(dirInput.value || DEFAULT_DIR), ['kdoc'],
            function (path) {
              dirInput.value = dirnameOf(path);
              nameInput.value = basenameOf(path);
              refreshWarn();
            });
        }
        dirInput.addEventListener('change', refreshList);
        refreshList();
        var row = el('div', {
          display: 'flex', justifyContent: 'flex-end', gap: '9px', marginTop: '18px'
        }, null, body);
        ghostBtn(row, '取消', function () { close(); finish(false); });
        primaryBtn(row, '儲存', function () {
          var name = nameInput.value.trim();
          if (!name) {
            warn.textContent = '請輸入檔案名稱。';
            nameInput.focus();
            return;
          }
          var target = normalizePath(dirInput.value.replace(/\/$/, '') + '/' + name);
          close();
          saveToPath(target, finish);
        });
        nameInput.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') {
            e.preventDefault();
            var target = normalizePath(
              dirInput.value.replace(/\/$/, '') + '/' + nameInput.value.trim());
            close();
            saveToPath(target, finish);
          }
        });
      }, { width: 560, onClose: function () { finish(false); } });
    }

    function downloadTextFile(filename, content, mime) {
      try {
        var blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
        return true;
      } catch (e) {
        notify('下載失敗', e.message, '⚠️');
        return false;
      }
    }

    function exportContent(kind) {
      if (kind === 'html') {
        return { content: htmlViaOffice(S.doc), ext: 'html', mime: 'text/html;charset=utf-8', label: 'HTML' };
      }
      if (kind === 'md') {
        return { content: markdownViaOffice(S.doc), ext: 'md', mime: 'text/markdown;charset=utf-8', label: 'Markdown' };
      }
      return { content: docPlainText(S.doc) + '\n', ext: 'txt', mime: 'text/plain;charset=utf-8', label: '純文字' };
    }

    function exportDialog(kind) {
      var exported = exportContent(kind);
      modal('匯出 ' + exported.label, function (body, close) {
        mkLabel(body, '檔案名稱');
        var nameInput = mkInput(body, '文件.' + exported.ext);
        nameInput.value = safeFileName(S.doc.title) + '.' + exported.ext;
        mkLabel(body, '虛擬檔案系統資料夾');
        var dirInput = mkInput(body, DEFAULT_DIR);
        dirInput.value = S.path ? dirnameOf(S.path) : DEFAULT_DIR;
        mkLabel(body, '預覽（前 1200 字元）');
        var preview = el('textarea', {
          width: '100%', height: '150px', boxSizing: 'border-box', resize: 'vertical',
          border: '1px solid ' + THEME.border, borderRadius: '9px', padding: '9px 11px',
          fontFamily: 'Consolas,"Courier New",monospace', fontSize: '11.5px',
          lineHeight: '1.55', background: '#fafbfc', color: THEME.paperText
        }, null, body);
        preview.readOnly = true;
        preview.value = exported.content.slice(0, 1200) +
          (exported.content.length > 1200 ? '\n…' : '');
        function targetPath() {
          return normalizePath(dirInput.value.replace(/\/$/, '') + '/' + nameInput.value.trim());
        }
        function saveToVfs() {
          try {
            writeFile(targetPath(), exported.content);
            notify('已匯出至虛擬檔案系統', targetPath());
            return true;
          } catch (e) {
            notify('匯出失敗', e.message, '⚠️');
            return false;
          }
        }
        var row = el('div', {
          display: 'flex', justifyContent: 'flex-end', gap: '9px', marginTop: '18px',
          flexWrap: 'wrap'
        }, null, body);
        ghostBtn(row, '取消', close);
        ghostBtn(row, '⬇ 下載到本機', function () {
          if (downloadTextFile(nameInput.value.trim() || ('文件.' + exported.ext),
              exported.content, exported.mime)) {
            notify('已開始下載', nameInput.value.trim());
          }
          close();
        });
        ghostBtn(row, '儲存至 VFS', function () {
          if (saveToVfs()) close();
        });
        primaryBtn(row, '兩者都做', function () {
          var ok = saveToVfs();
          downloadTextFile(nameInput.value.trim() || ('文件.' + exported.ext),
            exported.content, exported.mime);
          if (ok) close();
        });
      }, { width: 600 });
    }

    function importMarkdownDialog() {
      modal('匯入 Markdown', function (body, close) {
        mkLabel(body, '貼上 Markdown 內容');
        var textarea = el('textarea', {
          width: '100%', height: '190px', boxSizing: 'border-box', resize: 'vertical',
          border: '1px solid ' + THEME.border, borderRadius: '9px', padding: '10px 12px',
          fontFamily: 'Consolas,"Courier New",monospace', fontSize: '12.5px',
          lineHeight: '1.6', background: '#fff', color: THEME.paperText
        }, null, body);
        textarea.placeholder = '# 標題\n\n段落文字，支援 **粗體**、清單、表格、引言與程式碼區塊…';
        mkLabel(body, '或從虛擬檔案系統讀取 .md 檔');
        var pathRow = el('div', { display: 'flex', gap: '8px' }, null, body);
        var pathInput = mkInput(pathRow, DEFAULT_DIR + '/筆記.md');
        ghostBtn(pathRow, '讀取', function () {
          try {
            textarea.value = readFile(pathInput.value.trim());
            notify('已讀取', normalizePath(pathInput.value.trim()));
          } catch (e) {
            notify('讀取失敗', e.message, '⚠️');
          }
        });
        mkLabel(body, '或從本機選擇 .md 檔');
        var fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = '.md,.markdown,.txt';
        css(fileInput, { fontSize: '12.5px', fontFamily: 'inherit' });
        body.appendChild(fileInput);
        fileInput.addEventListener('change', function () {
          var file = fileInput.files && fileInput.files[0];
          if (!file) return;
          var reader = new FileReader();
          reader.onload = function () { textarea.value = String(reader.result || ''); };
          reader.readAsText(file);
        });
        var error = el('div', { color: THEME.danger, fontSize: '12px', marginTop: '8px' }, '', body);
        var row = el('div', {
          display: 'flex', justifyContent: 'flex-end', gap: '9px', marginTop: '18px',
          flexWrap: 'wrap'
        }, null, body);
        ghostBtn(row, '取消', close);
        ghostBtn(row, '附加到文末', function () {
          if (!textarea.value.trim()) {
            error.textContent = '請先貼上或讀取 Markdown 內容。';
            return;
          }
          var imported = fromMarkdownViaOffice(textarea.value);
          S.doc.blocks = S.doc.blocks.concat(imported.blocks);
          close();
          renderAll();
          markDirty();
          commitNow('匯入 Markdown');
          notify('已附加', 'Markdown 內容已加到文件末尾。');
        });
        primaryBtn(row, '取代目前文件', function () {
          if (!textarea.value.trim()) {
            error.textContent = '請先貼上或讀取 Markdown 內容。';
            return;
          }
          var md = textarea.value;
          close();
          guardUnsaved('匯入 Markdown').then(function (proceed) {
            if (!proceed) return;
            setDoc(fromMarkdownViaOffice(md), null, { dirty: true });
            focusFirstBlock();
            notify('已匯入 Markdown', '文件內容已取代（尚未儲存）。');
          });
        });
      }, { width: 640 });
    }

    function recentDialog() {
      modal('最近文件', function (body, close) {
        var recent = loadRecent();
        if (!recent.length) {
          el('div', { color: THEME.muted, lineHeight: '1.7', padding: '8px 0' },
            '尚無最近文件。開啟或儲存 .kdoc 後會出現在這裡。', body);
        }
        recent.forEach(function (entry) {
          var row = el('div', {
            display: 'flex', alignItems: 'center', gap: '10px', padding: '9px 11px',
            borderRadius: '9px', cursor: 'pointer'
          }, null, body);
          el('span', { fontSize: '18px' }, '📝', row);
          var texts = el('div', { flex: '1 1 auto', minWidth: '0' }, null, row);
          el('div', { fontWeight: '700' }, entry.title, texts);
          el('div', { fontSize: '12px', color: THEME.muted },
            entry.path + ' · ' + fmtDateTime(entry.at) +
            (fileExists(entry.path) ? '' : ' · ⚠️ 檔案不存在'), texts);
          var del = mkBtn(row, '✕', '移除紀錄', function (e) {
            e.stopPropagation();
            removeRecent(entry.path);
            close();
            recentDialog();
          }, { keepSelection: false, padding: '3px 7px' });
          del.style.color = THEME.muted;
          row.addEventListener('mouseenter', function () { row.style.background = THEME.hover; });
          row.addEventListener('mouseleave', function () { row.style.background = 'transparent'; });
          row.addEventListener('click', function () {
            close();
            openPathWithGuard(entry.path);
          });
        });
        var row = el('div', {
          display: 'flex', justifyContent: 'space-between', marginTop: '16px'
        }, null, body);
        if (recent.length) {
          var clearBtn = ghostBtn(row, '清除全部紀錄', function () {
            storageSet(STORAGE_RECENT, []);
            renderRecent();
            close();
          });
          clearBtn.style.color = THEME.danger;
        } else {
          el('div', {}, null, row);
        }
        ghostBtn(row, '關閉', close);
      }, { width: 560 });
    }

    /* ---------- 範本藝廊 / 新增文件 ---------- */

    function showGallery(isInitial) {
      var templates = normalizeTemplates();
      var usingBuiltin = !templates.length;
      if (usingBuiltin) templates = builtinTemplates();
      else {
        templates = [{
          id: 'blank', name: '空白文件', icon: '📄', desc: '從零開始撰寫',
          make: function () { return createDocViaOffice('未命名文件') || emptyDoc(); }
        }].concat(templates);
      }
      var draft = storageGet(STORAGE_DRAFT, null);
      modal(isInitial ? '文件編輯器 — 選擇範本或開啟文件' : '新增文件', function (body, close) {
        if (!S.officeOk) {
          el('div', {
            background: '#fff3e0', border: '1px solid #ffcc80', color: '#e65100',
            borderRadius: '9px', padding: '9px 12px', fontSize: '12.5px',
            lineHeight: '1.6', marginBottom: '13px'
          }, '⚠️ KOS.data.office 文件核心尚未載入，目前使用內建後備模型與範本；' +
             '編輯、存檔（.kdoc JSON）與匯出仍可正常運作。', body);
        }
        if (draft && draft.doc && draft.savedAt) {
          var draftCard = el('div', {
            display: 'flex', alignItems: 'center', gap: '12px',
            background: '#e8f5e9', border: '1px solid #a5d6a7', borderRadius: '11px',
            padding: '12px 15px', marginBottom: '15px', cursor: 'pointer'
          }, null, body);
          el('span', { fontSize: '24px' }, '💾', draftCard);
          var draftTexts = el('div', { flex: '1 1 auto', minWidth: '0' }, null, draftCard);
          el('div', { fontWeight: '700' },
            '還原自動儲存草稿：' + ((draft.doc && draft.doc.title) || '未命名文件'), draftTexts);
          el('div', { fontSize: '12px', color: THEME.muted },
            '草稿時間 ' + fmtDateTime(draft.savedAt) +
            (draft.path ? ' · ' + draft.path : ' · 尚未儲存至檔案'), draftTexts);
          primaryBtn(draftCard, '還原', function () {
            close();
            setDoc(draft.doc, draft.path || null, { dirty: true });
            focusFirstBlock();
            notify('已還原草稿', '自動儲存的草稿已載入。');
          });
          var discardDraft = ghostBtn(draftCard, '捨棄', function (e) {
            e.stopPropagation();
            storageRemove(STORAGE_DRAFT);
            close();
            showGallery(isInitial);
          });
          discardDraft.style.color = THEME.danger;
        }
        el('div', { fontWeight: '700', marginBottom: '9px' },
          '範本' + (usingBuiltin ? '（內建）' : ''), body);
        var grid = el('div', {
          display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(150px,1fr))',
          gap: '11px'
        }, null, body);
        templates.forEach(function (template) {
          var card = el('div', {
            border: '1px solid ' + THEME.border, borderRadius: '12px',
            padding: '16px 14px', cursor: 'pointer', background: '#fff',
            color: THEME.paperText, minHeight: '104px', boxSizing: 'border-box'
          }, null, grid);
          el('div', { fontSize: '30px', marginBottom: '8px' }, template.icon || '📄', card);
          el('div', { fontWeight: '700', fontSize: '14px' }, template.name, card);
          if (template.desc) {
            el('div', {
              fontSize: '12px', color: '#5b6472', lineHeight: '1.55', marginTop: '4px'
            }, template.desc, card);
          }
          card.addEventListener('mouseenter', function () {
            card.style.borderColor = THEME.accent;
            card.style.boxShadow = '0 8px 22px rgba(21,101,192,.18)';
          });
          card.addEventListener('mouseleave', function () {
            card.style.borderColor = THEME.border;
            card.style.boxShadow = 'none';
          });
          card.addEventListener('click', function () {
            var doc = null;
            try { doc = template.make(); } catch (e) { doc = null; }
            if (!doc) doc = emptyDoc(template.name);
            close();
            setDoc(doc, null, { dirty: template.id !== 'blank' && template.id !== 'builtin-blank' });
            focusFirstBlock();
            notify('已建立文件', '使用範本：' + template.name);
          });
        });
        var recent = loadRecent();
        if (recent.length) {
          el('div', { fontWeight: '700', margin: '18px 0 8px' }, '最近文件', body);
          recent.slice(0, 5).forEach(function (entry) {
            var row = el('div', {
              display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 11px',
              borderRadius: '9px', cursor: 'pointer'
            }, null, body);
            el('span', {}, '📝', row);
            var texts = el('div', { flex: '1 1 auto', minWidth: '0' }, null, row);
            el('div', { fontWeight: '600' }, entry.title, texts);
            el('div', { fontSize: '11.5px', color: THEME.muted }, entry.path, texts);
            row.addEventListener('mouseenter', function () { row.style.background = THEME.hover; });
            row.addEventListener('mouseleave', function () { row.style.background = 'transparent'; });
            row.addEventListener('click', function () {
              close();
              openPath(entry.path);
            });
          });
        }
        var row = el('div', {
          display: 'flex', justifyContent: 'space-between', gap: '9px', marginTop: '19px',
          flexWrap: 'wrap'
        }, null, body);
        ghostBtn(row, '📂 開啟現有文件…', function () {
          close();
          openDialog();
        });
        ghostBtn(row, isInitial ? '先用空白文件' : '取消', function () {
          close();
          if (isInitial) focusFirstBlock();
        });
      }, { width: 720, focus: false });
    }

    function newDocumentFlow() {
      guardUnsaved('建立新文件').then(function (proceed) {
        if (proceed) showGallery(false);
      });
    }

    /* ================================================================
       頁面設定 / 屬性 / 統計 / 說明對話框
       ================================================================ */

    function pageSetupDialog() {
      var pageSetup = S.doc.page;
      modal('頁面設定', function (body, close) {
        var grid = el('div', {
          display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 18px'
        }, null, body);
        var left = el('div', {}, null, grid);
        var right = el('div', {}, null, grid);
        mkLabel(left, '紙張大小');
        var sizeSelect = mkSelect(left, Object.keys(PAGE_SIZES).map(function (key) {
          return { value: key, label: PAGE_SIZES[key].label };
        }), '紙張大小', function (v) {
          pageSetup.size = v;
          applyPageSetup();
          markDirty();
        }, '100%');
        sizeSelect.value = pageSetup.size;
        mkLabel(left, '方向');
        var orientSelect = mkSelect(left, [
          { value: 'portrait', label: '直向' },
          { value: 'landscape', label: '橫向' }
        ], '方向', function (v) {
          pageSetup.orientation = v;
          applyPageSetup();
          markDirty();
        }, '100%');
        orientSelect.value = pageSetup.orientation;
        mkLabel(left, '邊界預設');
        var presetSelect = mkSelect(left, MARGIN_PRESETS.map(function (p) {
          return { value: p.id, label: p.label };
        }).concat([{ value: 'custom', label: '自訂' }]), '邊界預設', function (v) {
          var preset = MARGIN_PRESETS.filter(function (p) { return p.id === v; })[0];
          if (!preset) return;
          pageSetup.marginTop = preset.top;
          pageSetup.marginBottom = preset.bottom;
          pageSetup.marginLeft = preset.left;
          pageSetup.marginRight = preset.right;
          syncMarginInputs();
          applyPageSetup();
          markDirty();
        }, '100%');
        var marginInputs = {};
        [['marginTop', '上邊界（cm）'], ['marginBottom', '下邊界（cm）'],
         ['marginLeft', '左邊界（cm）'], ['marginRight', '右邊界（cm）']].forEach(function (pair) {
          mkLabel(left, pair[1]);
          var input = mkInput(left, '2.2');
          input.type = 'number';
          input.step = '0.1';
          input.min = '0';
          input.max = '8';
          input.value = String(pageSetup[pair[0]]);
          input.addEventListener('input', function () {
            var v = Number(input.value);
            if (isFinite(v)) {
              pageSetup[pair[0]] = clamp(v, 0, 8);
              presetSelect.value = 'custom';
              applyPageSetup();
              markDirty();
            }
          });
          marginInputs[pair[0]] = input;
        });
        function syncMarginInputs() {
          Object.keys(marginInputs).forEach(function (key) {
            marginInputs[key].value = String(pageSetup[key]);
          });
        }
        function checkboxRow(parent, label, key) {
          var wrap = el('label', {
            display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer',
            margin: '11px 0 3px', fontWeight: '600'
          }, null, parent);
          var cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = !!pageSetup[key];
          wrap.appendChild(cb);
          el('span', {}, label, wrap);
          cb.addEventListener('change', function () {
            pageSetup[key] = cb.checked;
            applyPageSetup();
            markDirty();
          });
          return cb;
        }
        checkboxRow(right, '顯示頁首', 'showHeader');
        mkLabel(right, '頁首文字');
        var headerInput = mkInput(right, '可用 {標題} {作者} {日期} {頁碼}');
        headerInput.value = pageSetup.headerText || '';
        headerInput.addEventListener('input', function () {
          pageSetup.headerText = headerInput.value;
          renderHeaderFooter();
          markDirty();
        });
        checkboxRow(right, '顯示頁尾', 'showFooter');
        mkLabel(right, '頁尾文字');
        var footerInput = mkInput(right, '可用 {標題} {作者} {日期} {頁碼}');
        footerInput.value = pageSetup.footerText || '';
        footerInput.addEventListener('input', function () {
          pageSetup.footerText = footerInput.value;
          renderHeaderFooter();
          markDirty();
        });
        checkboxRow(right, '顯示頁碼', 'showPageNumber');
        el('div', {
          color: THEME.muted, fontSize: '12px', lineHeight: '1.65', marginTop: '14px'
        }, '代碼說明：{標題} 文件標題、{作者} 作者、{日期} 今天日期、{頁碼} 頁碼。' +
           '頁面上的頁首 / 頁尾也可以直接點選編輯。', right);
        var row = el('div', {
          display: 'flex', justifyContent: 'flex-end', marginTop: '19px'
        }, null, body);
        primaryBtn(row, '完成', function () {
          commitNow('頁面設定');
          syncSidebarInfo();
          close();
        });
      }, { width: 640 });
    }

    function statRow(parent, label, value) {
      var row = el('div', {
        display: 'flex', justifyContent: 'space-between', gap: '16px',
        padding: '7px 2px', borderBottom: '1px solid ' + THEME.border
      }, null, parent);
      el('span', { color: THEME.muted }, label, row);
      el('span', { fontWeight: '700', textAlign: 'right' }, String(value), row);
      return row;
    }

    function wordCountDialog() {
      var stats = statsViaOffice(S.doc);
      modal('字數統計', function (body, close) {
        statRow(body, '總字數（中文字 + 英文詞）', fmtNum(stats.words));
        statRow(body, '中文字元', fmtNum(stats.cjkChars));
        statRow(body, '英文詞彙', fmtNum(stats.latinWords));
        statRow(body, '字元數（含空白）', fmtNum(stats.chars));
        statRow(body, '字元數（不含空白）', fmtNum(stats.charsNoSpace));
        statRow(body, '句子', fmtNum(stats.sentences));
        statRow(body, '段落', fmtNum(stats.paragraphs));
        statRow(body, '標題', fmtNum(stats.headings));
        statRow(body, '清單項目', fmtNum(stats.listItems));
        statRow(body, '表格 / 圖片', stats.tables + ' / ' + stats.images);
        statRow(body, '區塊總數', fmtNum(stats.blocks));
        statRow(body, '預估頁數', (S.pageCount || 1) + ' 頁');
        statRow(body, '預估閱讀時間', '約 ' + stats.readingMinutes + ' 分鐘');
        var row = el('div', {
          display: 'flex', justifyContent: 'flex-end', marginTop: '17px'
        }, null, body);
        primaryBtn(row, '關閉', close);
      }, { width: 440 });
    }

    function propertiesDialog() {
      var stats = statsViaOffice(S.doc);
      var pageSetup = S.doc.page || defaultPage();
      modal('文件屬性', function (body, close) {
        mkLabel(body, '標題');
        var titleField = mkInput(body, '文件標題');
        titleField.value = S.doc.title || '';
        titleField.addEventListener('input', function () {
          S.doc.title = titleField.value;
          titleInput.value = titleField.value;
          markDirty();
          updateWindowTitle();
          syncSidebarInfo();
        });
        mkLabel(body, '作者');
        var authorField = mkInput(body, '作者姓名');
        authorField.value = S.doc.author || '';
        authorField.addEventListener('input', function () {
          S.doc.author = authorField.value;
          authorInput.value = authorField.value;
          markDirty();
          syncSidebarInfo();
        });
        el('div', { height: '12px' }, null, body);
        statRow(body, '檔案路徑', S.path || '（尚未儲存）');
        statRow(body, '建立時間', fmtDateTime(S.doc.createdAt));
        statRow(body, '最後更新', fmtDateTime(S.doc.updatedAt));
        statRow(body, '紙張', pageSetup.size + ' · ' +
          (pageSetup.orientation === 'landscape' ? '橫向' : '直向'));
        statRow(body, '邊界（cm）',
          '上 ' + pageSetup.marginTop + ' / 下 ' + pageSetup.marginBottom +
          ' / 左 ' + pageSetup.marginLeft + ' / 右 ' + pageSetup.marginRight);
        statRow(body, '字數 / 區塊', fmtNum(stats.words) + ' 字 / ' + stats.blocks + ' 區塊');
        statRow(body, '文件核心', S.officeOk ? 'KOS.data.office 已載入' : '後備模式（office 未載入）');
        var row = el('div', {
          display: 'flex', justifyContent: 'flex-end', gap: '9px', marginTop: '17px'
        }, null, body);
        ghostBtn(row, '頁面設定…', function () {
          close();
          pageSetupDialog();
        });
        primaryBtn(row, '完成', function () {
          commitNow('文件屬性');
          close();
        });
      }, { width: 500 });
    }

    function shortcutsDialog() {
      modal('鍵盤快捷鍵', function (body, close) {
        var table = el('div', { maxHeight: '420px', overflowY: 'auto' }, null, body);
        SHORTCUTS.forEach(function (pair) {
          var row = el('div', {
            display: 'flex', justifyContent: 'space-between', gap: '18px',
            padding: '6px 4px', borderBottom: '1px solid ' + THEME.border
          }, null, table);
          el('span', {
            fontFamily: 'Consolas,"Courier New",monospace', fontSize: '12px',
            background: '#eef0f3', borderRadius: '5px', padding: '2px 8px',
            whiteSpace: 'nowrap'
          }, pair[0], row);
          el('span', { textAlign: 'right' }, pair[1], row);
        });
        var row = el('div', {
          display: 'flex', justifyContent: 'flex-end', marginTop: '16px'
        }, null, body);
        primaryBtn(row, '關閉', close);
      }, { width: 560 });
    }

    function aboutDialog() {
      infoDialog('關於文件編輯器',
        '📝 文件編輯器（WhiskyBoss Everything）\n\n' +
        '區塊式文字處理器：標題、段落、清單、表格、圖片、提示框與程式碼區塊，' +
        '支援斜線指令、Markdown 快捷輸入、尋找取代、目錄側欄、頁首頁尾與頁面設定。\n\n' +
        '文件以 .kdoc 格式儲存在虛擬檔案系統 ' + DEFAULT_DIR + '，' +
        '可匯出 HTML / Markdown / 純文字，或列印為 PDF。\n\n' +
        '文件模型由 KOS.data.office 提供' +
        (S.officeOk ? '（目前已載入）。' : '（目前未載入，使用內建後備邏輯）。') +
        '\n編輯內容會自動儲存草稿，意外關閉後可在範本藝廊還原。');
    }

    /* ================================================================
       列印（注入 print stylesheet）
       ================================================================ */

    function extractBodyHTML(html) {
      var match = String(html || '').match(/<body[^>]*>([\s\S]*)<\/body>/i);
      return match ? match[1] : String(html || '');
    }

    function printDocument() {
      var pageSetup = S.doc.page || defaultPage();
      var size = PAGE_SIZES[pageSetup.size] || PAGE_SIZES.A4;
      var landscape = pageSetup.orientation === 'landscape';
      var bodyHTML = extractBodyHTML(htmlViaOffice(S.doc));
      var headerHTML = pageSetup.showHeader && pageSetup.headerText
        ? '<div class="kdoc-print-header">' + esc(renderTokens(pageSetup.headerText, 1)) + '</div>'
        : '';
      var footerParts = [];
      if (pageSetup.showFooter && pageSetup.footerText) {
        footerParts.push(esc(renderTokens(pageSetup.footerText, 1)));
      }
      if (pageSetup.showFooter && pageSetup.showPageNumber) {
        footerParts.push('第 1 頁' + (S.pageCount > 1 ? ' / 共 ' + S.pageCount + ' 頁' : ''));
      }
      var footerHTML = footerParts.length
        ? '<div class="kdoc-print-footer">' + footerParts.join('　·　') + '</div>' : '';

      var oldStyle = document.getElementById('kdoc-print-style');
      if (oldStyle) oldStyle.remove();
      var oldRoot = document.getElementById('kdoc-print-root');
      if (oldRoot) oldRoot.remove();

      var style = document.createElement('style');
      style.id = 'kdoc-print-style';
      style.textContent =
        '@media print {' +
        '@page { size: ' + (landscape ? size.h : size.w) + 'mm ' +
          (landscape ? size.w : size.h) + 'mm; margin: ' +
          pageSetup.marginTop + 'cm ' + pageSetup.marginRight + 'cm ' +
          pageSetup.marginBottom + 'cm ' + pageSetup.marginLeft + 'cm; }' +
        'body > *:not(#kdoc-print-root) { display: none !important; }' +
        '#kdoc-print-root { display: block !important; position: static !important; }' +
        '}' +
        '#kdoc-print-root { display: none; }' +
        '#kdoc-print-root .kdoc-print-header { color:#5b6472; font-size:12px;' +
        'border-bottom:1px solid #d5d9e0; padding-bottom:8px; margin-bottom:18px; }' +
        '#kdoc-print-root .kdoc-print-footer { color:#5b6472; font-size:12px;' +
        'border-top:1px solid #d5d9e0; padding-top:8px; margin-top:24px; text-align:center; }' +
        '#kdoc-print-root { font-family:"Microsoft JhengHei","PingFang TC","Noto Sans TC",sans-serif;' +
        'color:#1f2430; line-height:1.75; font-size:12pt; }' +
        '#kdoc-print-root h1{font-size:24pt} #kdoc-print-root h2{font-size:19pt}' +
        '#kdoc-print-root h3{font-size:16pt} #kdoc-print-root h4{font-size:14pt}' +
        '#kdoc-print-root blockquote{border-left:4px solid #c9ced6;margin:12px 0;' +
        'padding:4px 16px;color:#454c59}' +
        '#kdoc-print-root pre{background:#f4f5f7;border-radius:8px;padding:14px 16px;' +
        'overflow:auto;font-family:Consolas,monospace;font-size:10.5pt;line-height:1.6;' +
        'white-space:pre-wrap}' +
        '#kdoc-print-root code{background:#eef0f3;border-radius:4px;padding:1px 5px;' +
        'font-family:Consolas,monospace;font-size:.92em}' +
        '#kdoc-print-root pre code{background:none;padding:0}' +
        '#kdoc-print-root a{color:#1565c0} #kdoc-print-root img{max-width:100%}' +
        '#kdoc-print-root table{border-collapse:collapse;width:100%}' +
        '#kdoc-print-root th,#kdoc-print-root td{border:1px solid #c9ced6;padding:6px 10px}';
      document.head.appendChild(style);

      var printRoot = document.createElement('div');
      printRoot.id = 'kdoc-print-root';
      printRoot.innerHTML = headerHTML + bodyHTML + footerHTML;
      document.body.appendChild(printRoot);

      var cleaned = false;
      function cleanup() {
        if (cleaned) return;
        cleaned = true;
        if (style.parentNode) style.parentNode.removeChild(style);
        if (printRoot.parentNode) printRoot.parentNode.removeChild(printRoot);
        window.removeEventListener('afterprint', cleanup);
      }
      window.addEventListener('afterprint', cleanup);
      setTimeout(function () {
        try {
          window.print();
        } catch (e) {
          notify('列印失敗', e.message, '⚠️');
        }
        setTimeout(cleanup, 1200);
      }, 60);
    }

    /* ================================================================
       全域鍵盤快捷鍵
       ================================================================ */

    root.addEventListener('keydown', function (e) {
      if (S.destroyed) return;
      var mod = e.ctrlKey || e.metaKey;
      var key = String(e.key || '').toLowerCase();
      var target = e.target;
      var inField = target && (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
      var inHeaderFooter = target === headerEl || target === footerEl;

      if (e.key === 'Escape') {
        if (S.slash) { closeSlashMenu(); return; }
        if (openMenuEl) { closeMenu(); return; }
        if (S.find.open && !inField) { closeFind(); return; }
        if (S.focusMode && !modalStack.length) {
          S.focusMode = false;
          applyChromeVisibility();
          return;
        }
        return;
      }
      if (modalStack.length) return;
      if (!mod) return;

      var fileKeys = ['s', 'o', 'n', 'p', 'f', 'h'];
      if ((inField || inHeaderFooter) && fileKeys.indexOf(key) === -1) return;

      function handled(fn) {
        e.preventDefault();
        e.stopPropagation();
        fn();
      }

      if (key === 's' && e.shiftKey) { handled(function () { saveDocument(true); }); return; }
      if (key === 's') { handled(function () { saveDocument(false); }); return; }
      if (key === 'o') { handled(openDialog); return; }
      if (key === 'n') { handled(newDocumentFlow); return; }
      if (key === 'p') { handled(printDocument); return; }
      if (key === 'f') { handled(function () { openFind(false); }); return; }
      if (key === 'h') { handled(function () { openFind(true); }); return; }
      if (inField || inHeaderFooter) return;

      if (key === 'z' && e.shiftKey) { handled(redo); return; }
      if (key === 'z') { handled(undo); return; }
      if (key === 'y') { handled(redo); return; }
      if (key === 'b') { handled(function () { toggleMark('bold'); }); return; }
      if (key === 'i') { handled(function () { toggleMark('italic'); }); return; }
      if (key === 'u') { handled(function () { toggleMark('underline'); }); return; }
      if (key === 'e') { handled(function () { toggleMark('code'); }); return; }
      if (key === 'x' && e.shiftKey) { handled(function () { toggleMark('strike'); }); return; }
      if (key === 'k') { handled(function () { linkDialog(); }); return; }
      if (key === 'd') {
        handled(function () {
          if (S.activeBlockId) duplicateBlockById(S.activeBlockId);
        });
        return;
      }
      if (key === 'a') {
        var info = getSelectionInfo();
        if (info) {
          handled(selectCurrentBlock);
          return;
        }
        return;
      }
      if (key === 'l' && e.shiftKey) { handled(function () { toggleList('unordered'); }); return; }
      if (key === '7' && e.shiftKey) { handled(function () { toggleList('ordered'); }); return; }
      if (key === '9' && e.shiftKey) { handled(function () { toggleList('checklist'); }); return; }
      if (key === ']') { handled(function () { indentSelection(1); }); return; }
      if (key === '[') { handled(function () { indentSelection(-1); }); return; }
      if (e.altKey && /^[0-6]$/.test(key)) {
        handled(function () {
          setBlockStyle(key === '0' ? 'paragraph' : 'heading:' + key);
        });
        return;
      }
      if (e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        handled(function () {
          if (!S.activeBlockId) return;
          var idx = blockIndex(S.activeBlockId);
          moveBlockById(S.activeBlockId, idx + (e.key === 'ArrowUp' ? -1 : 1));
        });
        return;
      }
      if (e.shiftKey && e.key === 'Backspace') {
        handled(function () {
          if (S.activeBlockId) deleteBlockById(S.activeBlockId, true);
        });
        return;
      }
      if (key === '=' || key === '+') {
        handled(function () { setZoom(S.zoom + 0.1, false); });
        return;
      }
      if (key === '-') {
        handled(function () { setZoom(S.zoom - 0.1, false); });
        return;
      }
      if (key === '0') {
        handled(function () { setZoom(1, false); });
      }
    });

    /* ================================================================
       關閉保護、清理與初始化
       ================================================================ */

    function cleanup() {
      if (S.destroyed) return;
      S.destroyed = true;
      document.removeEventListener('selectionchange', onSelectionChange);
      if (autosaveTimer) clearTimeout(autosaveTimer);
      if (S.pendingCommit) clearTimeout(S.pendingCommit);
      closeSlashMenu();
      closeMenu();
      /* 關閉前最後保存一次草稿，避免遺失未儲存內容 */
      storageSet(STORAGE_DRAFT, {
        doc: clone(S.doc), path: S.path, savedAt: Date.now()
      });
    }

    if (typeof win.onClose === 'function') {
      win.onClose(function () {
        if (S.forceClose || !S.dirty) {
          cleanup();
          return true;
        }
        modal('未儲存的變更', function (body, close) {
          el('div', { lineHeight: '1.65', padding: '4px 0' },
            '「' + (S.doc.title || '未命名文件') + '」有尚未儲存的變更，' +
            '草稿已自動保存。要在關閉前儲存至檔案嗎？', body);
          var row = el('div', {
            display: 'flex', justifyContent: 'flex-end', gap: '9px', marginTop: '18px',
            flexWrap: 'wrap'
          }, null, body);
          ghostBtn(row, '取消', close);
          var discardBtn = ghostBtn(row, '不儲存，直接關閉', function () {
            close();
            S.forceClose = true;
            cleanup();
            if (typeof win.close === 'function') win.close();
          });
          discardBtn.style.color = THEME.danger;
          primaryBtn(row, '儲存並關閉', function () {
            close();
            saveDocument(false, function (saved) {
              if (saved) {
                S.forceClose = true;
                cleanup();
                if (typeof win.close === 'function') win.close();
              }
            });
          });
        }, { width: 470 });
        return false;
      });
    }

    if (typeof win.onResize === 'function') {
      win.onResize(function () {
        if (S.destroyed) return;
        if (S.zoomFit) setZoom(S.zoom, true);
        else scheduleGuides();
      });
    }

    /* ---------- 初始文件 ---------- */
    applyChromeVisibility();
    renderRecent();
    if (args.path) {
      setDoc(emptyDoc(), null, { dirty: false });
      openPath(args.path);
    } else if (typeof args.markdown === 'string') {
      setDoc(fromMarkdownViaOffice(args.markdown, args.title), null, { dirty: true });
      focusFirstBlock();
    } else if (args.template) {
      var templates = normalizeTemplates();
      var chosen = templates.filter(function (t) { return t.id === args.template; })[0] ||
        builtinTemplates().filter(function (t) { return t.id === args.template; })[0];
      var templateDoc = null;
      if (chosen) {
        try { templateDoc = chosen.make(); } catch (e) { templateDoc = null; }
      }
      setDoc(templateDoc || emptyDoc(args.title), null, { dirty: !!templateDoc });
      focusFirstBlock();
    } else if (isObj(args.doc)) {
      setDoc(args.doc, args.path || null, { dirty: false });
      focusFirstBlock();
    } else {
      var initial = createDocViaOffice(args.title || '未命名文件') || emptyDoc(args.title);
      setDoc(initial, null, { dirty: false });
      showGallery(true);
    }
    if (S.zoomFit) setZoom(S.zoom, true);
    updateStatus();
    updateToolbarState();

    return {
      getDoc: function () { return clone(S.doc); },
      getPath: function () { return S.path; },
      isDirty: function () { return S.dirty; },
      save: function () { saveDocument(false); },
      openPath: openPath,
      setDoc: function (doc, path) { setDoc(doc, path || null, { dirty: false }); },
      root: root
    };
  }

  /* ================================================================
     對外 API 與應用註冊
     ================================================================ */

  KOS.data.docs = {
    version: '1.0.0',
    appId: APP_ID,
    open: openDocs,
    normalizeDoc: normalizeDoc,
    normalizeBlock: normalizeBlock,
    normalizeRuns: normalizeRuns,
    emptyDoc: emptyDoc,
    emptyBlock: emptyBlock,
    runsToHTML: runsToHTML,
    htmlToRuns: function (rootEl) {
      return typeof document === 'undefined' ? [] : htmlToRuns(rootEl);
    },
    htmlStringToRuns: htmlStringToRuns,
    docToPlainText: docPlainText,
    blockPlainText: blockPlainText,
    docToHTMLFallback: docToHTMLFallback,
    docToMarkdownFallback: docToMarkdownFallback,
    docFromMarkdownFallback: docFromMarkdownFallback,
    parseInlineMarkdown: parseInlineMarkdown,
    computeStats: computeStats,
    computeTOC: computeTOC,
    builtinTemplates: function () {
      return builtinTemplates().map(function (t) {
        return { id: t.id, name: t.name, icon: t.icon, desc: t.desc };
      });
    },
    officeReady: officeReady,
    BLOCK_META: BLOCK_META,
    SLASH_ITEMS: SLASH_ITEMS
  };

  if (typeof document !== 'undefined' && typeof KOS.registerApp === 'function') {
    KOS.registerApp({
      id: 'data-docs',
      name: '文件編輯器',
      icon: '📝',
      category: '辦公',
      width: 1040,
      height: 740,
      open: function (args, win) { return openDocs(args, win); }
    });
  }
})();
