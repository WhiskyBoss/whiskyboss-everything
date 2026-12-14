/* WhiskyBoss Everything — SQL 資料庫管理介面（data-sql）
   依賴（執行期，由其他 data 模組提供，缺失時顯示友善提示）：
     KOS.data.sql        { createDB, deserialize, query }
     db 實例方法          query / exec / tables / schema / indexes / serialize /
                         seedDemo / stats / explain / saveToVFS / loadFromVFS
     KOS.data.sqlLexer   { highlight(sql)->[{text,cls}], format(sql) }
     KOS.data.sqlFunctions { list }
   本檔同時匯出純函式工具到 KOS.data.sqlUI（CSV、DDL 產生、結果正規化、
   語句切分、ER 版面等），可在 Node vm 中無 DOM 載入測試。
   樣式見 css/data.css（data- 前綴，可供其他 data UI 共用）。 */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.data = KOS.data || {};

  /* ================================================================
     純函式工具（無 DOM 依賴）
     ================================================================ */

  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isArr(v) { return Array.isArray(v); }
  function str(v) { return v === undefined || v === null ? '' : String(v); }
  function trim(v) { return str(v).trim(); }

  function escHtml(s) {
    return str(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtInt(n) {
    n = Number(n);
    if (!isFinite(n)) return '—';
    var neg = n < 0;
    var s = String(Math.round(Math.abs(n)));
    var out = '';
    while (s.length > 3) {
      out = ',' + s.slice(-3) + out;
      s = s.slice(0, -3);
    }
    return (neg ? '-' : '') + s + out;
  }

  function fmtMs(ms) {
    ms = Number(ms);
    if (!isFinite(ms) || ms < 0) return '—';
    if (ms < 1) return ms.toFixed(2) + ' ms';
    if (ms < 100) return ms.toFixed(1) + ' ms';
    if (ms < 10000) return Math.round(ms) + ' ms';
    return (ms / 1000).toFixed(2) + ' 秒';
  }

  function fmtBytes(n) {
    n = Number(n);
    if (!isFinite(n) || n < 0) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1048576).toFixed(2) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }

  function fmtTime(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    function p(x) { return (x < 10 ? '0' : '') + x; }
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function fmtDateTime(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    function p(x) { return (x < 10 ? '0' : '') + x; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
      ' ' + fmtTime(ts);
  }

  function relTime(ts, now) {
    var diff = (now || Date.now()) - Number(ts);
    if (!isFinite(diff)) return '';
    if (diff < 5000) return '剛剛';
    if (diff < 60000) return Math.floor(diff / 1000) + ' 秒前';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' 分鐘前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小時前';
    if (diff < 2592000000) return Math.floor(diff / 86400000) + ' 天前';
    return fmtDateTime(ts);
  }

  /* ---------- SQL 字面值與識別字 ---------- */

  var IDENT_RE = /^[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff]*$/;

  function isValidIdent(name) {
    return typeof name === 'string' && IDENT_RE.test(name.trim());
  }

  function quoteIdent(name) {
    return '"' + str(name).replace(/"/g, '""') + '"';
  }

  function sqlLiteral(v) {
    if (v === null || v === undefined) return 'NULL';
    if (typeof v === 'number') {
      if (!isFinite(v)) return 'NULL';
      return String(v);
    }
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    if (v instanceof Date) return "'" + v.toISOString() + "'";
    return "'" + str(v).replace(/'/g, "''") + "'";
  }

  /* 把使用者在儲存格編輯框輸入的文字，依欄位型別轉成 JS 值。
     輸入字面 NULL（不分大小寫）代表 SQL NULL；空字串維持空字串。 */
  function coerceInput(text, typeHint) {
    var t = str(text);
    if (/^null$/i.test(t.trim())) return null;
    var type = str(typeHint).toUpperCase();
    if (/INT|REAL|FLOAT|DOUBLE|NUMERIC|DECIMAL/.test(type)) {
      if (t.trim() === '') return null;
      var n = Number(t);
      if (isFinite(n)) return n;
      return t;
    }
    if (/BOOL/.test(type)) {
      if (/^(true|1|yes|y|是)$/i.test(t.trim())) return true;
      if (/^(false|0|no|n|否)$/i.test(t.trim())) return false;
      return t;
    }
    if (type === '' && /^-?\d+$/.test(t.trim())) {
      var i = Number(t);
      if (Math.abs(i) < 9007199254740991) return i;
    }
    if (type === '' && /^-?\d+\.\d+$/.test(t.trim())) return Number(t);
    return t;
  }

  function displayValue(v) {
    if (v === null || v === undefined) return 'NULL';
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    if (v instanceof Date) return v.toISOString();
    if (isObj(v) || isArr(v)) {
      try { return JSON.stringify(v); } catch (e) { return str(v); }
    }
    return str(v);
  }

  function valueKind(v) {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'number') return 'num';
    if (typeof v === 'boolean') return 'bool';
    if (isObj(v) || isArr(v)) return 'blob';
    if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) && v.trim() !== '') {
      return 'numstr';
    }
    return 'text';
  }

  /* ---------- 語句切分（尊重字串 / 引號識別字 / 註解） ---------- */

  function splitStatements(sql) {
    var src = str(sql);
    var out = [];
    var buf = '';
    var i = 0;
    var n = src.length;
    while (i < n) {
      var c = src[i];
      var c2 = i + 1 < n ? src[i + 1] : '';
      if (c === '-' && c2 === '-') {
        var eol = src.indexOf('\n', i);
        if (eol === -1) eol = n;
        buf += src.slice(i, eol);
        i = eol;
        continue;
      }
      if (c === '/' && c2 === '*') {
        var end = src.indexOf('*/', i + 2);
        end = end === -1 ? n : end + 2;
        buf += src.slice(i, end);
        i = end;
        continue;
      }
      if (c === "'" || c === '"' || c === '`') {
        var j = i + 1;
        while (j < n) {
          if (src[j] === c) {
            if (src[j + 1] === c) { j += 2; continue; }
            j++;
            break;
          }
          if (c === "'" && src[j] === '\\') { j += 2; continue; }
          j++;
        }
        buf += src.slice(i, j);
        i = j;
        continue;
      }
      if (c === '[') {
        var close = src.indexOf(']', i + 1);
        close = close === -1 ? n : close + 1;
        buf += src.slice(i, close);
        i = close;
        continue;
      }
      if (c === ';') {
        buf += c;
        if (stripComments(buf).trim() !== '') out.push(buf.trim());
        buf = '';
        i++;
        continue;
      }
      buf += c;
      i++;
    }
    if (stripComments(buf).trim() !== '') out.push(buf.trim());
    return out;
  }

  function stripComments(sql) {
    return str(sql)
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/--[^\n]*/g, ' ');
  }

  function firstKeyword(sql) {
    var s = stripComments(sql).trim();
    s = s.replace(/^\(+/, '').trim();
    var m = s.match(/^[A-Za-z]+/);
    return m ? m[0].toUpperCase() : '';
  }

  var READ_ONLY_KW = {
    SELECT: 1, WITH: 1, PRAGMA: 1, EXPLAIN: 1, SHOW: 1, DESCRIBE: 1,
    DESC: 1, VALUES: 1
  };
  var DDL_KW = {
    CREATE: 1, DROP: 1, ALTER: 1, TRUNCATE: 1, RENAME: 1
  };

  function isReadOnly(sql) {
    var kw = firstKeyword(sql);
    if (kw === 'WITH') {
      /* WITH ... INSERT/UPDATE/DELETE 仍是寫入 */
      var body = stripComments(sql).toUpperCase();
      return !/\b(INSERT|UPDATE|DELETE)\b/.test(body);
    }
    return !!READ_ONLY_KW[kw];
  }

  function isDDL(sql) { return !!DDL_KW[firstKeyword(sql)]; }

  function countPlaceholders(sql) {
    var clean = stripComments(sql)
      .replace(/'(?:[^']|'')*'/g, "''")
      .replace(/"(?:[^"]|"")*"/g, '""');
    var m = clean.match(/\?/g);
    return m ? m.length : 0;
  }

  /* 解析參數輸入框：JSON 陣列優先，否則逗號分隔（數字自動轉型） */
  function parseParams(text) {
    var t = trim(text);
    if (t === '') return [];
    if (t.charAt(0) === '[') {
      var parsed = JSON.parse(t);
      if (!isArr(parsed)) throw new Error('參數 JSON 必須是陣列');
      return parsed;
    }
    return splitCsvLine(t).map(function (part) {
      var p = part.trim();
      if (/^null$/i.test(p)) return null;
      if (/^(true|false)$/i.test(p)) return p.toLowerCase() === 'true';
      if (/^-?\d+(\.\d+)?$/.test(p)) return Number(p);
      if (p.length >= 2 && p.charAt(0) === "'" && p.charAt(p.length - 1) === "'") {
        return p.slice(1, -1).replace(/''/g, "'");
      }
      return p;
    });
  }

  /* ---------- CSV（RFC 4180） ---------- */

  function parseCSV(text) {
    var src = str(text).replace(/^\uFEFF/, '');
    var rows = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    var i = 0;
    var n = src.length;
    function endField() { row.push(field); field = ''; }
    function endRow() {
      endField();
      if (!(row.length === 1 && row[0] === '' && rows.length > 0)) rows.push(row);
      row = [];
    }
    while (i < n) {
      var c = src[i];
      if (inQuotes) {
        if (c === '"') {
          if (src[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQuotes = false;
          i++;
          continue;
        }
        field += c;
        i++;
        continue;
      }
      if (c === '"' && field === '') { inQuotes = true; i++; continue; }
      if (c === ',') { endField(); i++; continue; }
      if (c === '\r') {
        if (src[i + 1] === '\n') i++;
        endRow();
        i++;
        continue;
      }
      if (c === '\n') { endRow(); i++; continue; }
      field += c;
      i++;
    }
    if (field !== '' || row.length > 0) endRow();
    /* 去掉尾端完全空白列 */
    while (rows.length > 0) {
      var last = rows[rows.length - 1];
      var allEmpty = last.every(function (v) { return trim(v) === ''; });
      if (allEmpty) rows.pop(); else break;
    }
    return rows;
  }

  function splitCsvLine(line) {
    var rows = parseCSV(line);
    return rows.length ? rows[0] : [];
  }

  function csvEscape(v) {
    if (v === null || v === undefined) return '';
    var s = typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : str(v);
    if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function toCSV(columns, rows) {
    var lines = [];
    lines.push(columns.map(function (c) { return csvEscape(colName(c)); }).join(','));
    rows.forEach(function (r) {
      lines.push(r.map(csvEscape).join(','));
    });
    return lines.join('\r\n') + '\r\n';
  }

  function toTSV(columns, rows) {
    var lines = [columns.map(function (c) { return colName(c); }).join('\t')];
    rows.forEach(function (r) {
      lines.push(r.map(function (v) {
        return v === null || v === undefined ? '' : displayValue(v).replace(/[\t\n\r]/g, ' ');
      }).join('\t'));
    });
    return lines.join('\n');
  }

  function rowsToObjects(columns, rows) {
    return rows.map(function (r) {
      var o = {};
      columns.forEach(function (c, idx) { o[colName(c)] = r[idx]; });
      return o;
    });
  }

  /* 依 CSV 內容推測欄位型別：INTEGER / REAL / BOOLEAN / TEXT */
  function inferColumnType(values) {
    var seen = 0;
    var allInt = true;
    var allNum = true;
    var allBool = true;
    values.forEach(function (v) {
      var t = trim(v);
      if (t === '' || /^null$/i.test(t)) return;
      seen++;
      if (!/^-?\d+$/.test(t)) allInt = false;
      if (!/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(t)) allNum = false;
      if (!/^(true|false)$/i.test(t)) allBool = false;
    });
    if (seen === 0) return 'TEXT';
    if (allBool) return 'BOOLEAN';
    if (allInt) return 'INTEGER';
    if (allNum) return 'REAL';
    return 'TEXT';
  }

  function sanitizeColumnName(name, fallbackIdx) {
    var s = trim(name).replace(/\s+/g, '_').replace(/[^\w\u4e00-\u9fff]/g, '_');
    if (s === '' || /^\d/.test(s)) s = 'col_' + (fallbackIdx + 1) + (s ? '_' + s : '');
    return s;
  }

  function dedupeNames(names) {
    var seen = {};
    return names.map(function (name) {
      var base = name;
      var k = 2;
      while (seen[name]) { name = base + '_' + k; k++; }
      seen[name] = true;
      return name;
    });
  }

  /* ---------- 引擎回傳值正規化（容忍多種形狀） ---------- */

  function colName(c) {
    if (c === null || c === undefined) return '';
    if (typeof c === 'string') return c;
    return str(c.name || c.column || c.field || c.title || '');
  }

  function normalizeColumn(c) {
    if (typeof c === 'string') {
      return { name: c, type: '', pk: false, fk: null, notNull: false,
        unique: false, def: null };
    }
    c = c || {};
    var fk = null;
    var ref = c.fk || c.references || c.ref || c.foreignKey || c.foreign_key || null;
    if (typeof ref === 'string' && ref) {
      var dot = ref.lastIndexOf('.');
      fk = dot > 0
        ? { table: ref.slice(0, dot), column: ref.slice(dot + 1) }
        : { table: ref, column: '' };
    } else if (isObj(ref)) {
      fk = {
        table: str(ref.table || ref.refTable || ref.referencedTable || ''),
        column: str(ref.column || ref.refColumn || ref.referencedColumn || '')
      };
      if (!fk.table) fk = null;
    }
    if (!fk && (c.refTable || c.referencedTable)) {
      fk = { table: str(c.refTable || c.referencedTable),
        column: str(c.refColumn || c.referencedColumn || '') };
    }
    return {
      name: colName(c),
      type: str(c.type || c.dataType || c.datatype || ''),
      pk: !!(c.pk || c.primaryKey || c.primary_key || c.isPk),
      fk: fk,
      notNull: !!(c.notNull || c.not_null || c.required ||
        (c.nullable === false)),
      unique: !!c.unique,
      def: c.default !== undefined ? c.default
        : (c.defaultValue !== undefined ? c.defaultValue : null)
    };
  }

  function normalizeColumns(list) {
    if (!isArr(list)) return [];
    return list.map(normalizeColumn).filter(function (c) { return c.name !== ''; });
  }

  /* 把 db.query / exec 的各種回傳形狀統一成
     { columns:[{name,type}], rows:[[v]], affected, message } */
  function normalizeResult(res) {
    var out = { columns: [], rows: [], affected: null, message: '' };
    if (res === null || res === undefined) return out;
    if (typeof res === 'number') { out.affected = res; return out; }
    if (typeof res === 'string') { out.message = res; return out; }
    if (isArr(res)) {
      if (res.length === 0) return out;
      if (isObj(res[0])) {
        var keys = [];
        res.forEach(function (r) {
          Object.keys(r).forEach(function (k) {
            if (keys.indexOf(k) === -1) keys.push(k);
          });
        });
        out.columns = keys.map(function (k) { return { name: k, type: '' }; });
        out.rows = res.map(function (r) {
          return keys.map(function (k) { return r[k] === undefined ? null : r[k]; });
        });
        return out;
      }
      var width = 0;
      res.forEach(function (r) { if (isArr(r)) width = Math.max(width, r.length); });
      out.columns = [];
      for (var i = 0; i < width; i++) out.columns.push({ name: 'col' + (i + 1), type: '' });
      out.rows = res.map(function (r) { return isArr(r) ? r.slice() : [r]; });
      return out;
    }
    if (isObj(res)) {
      if (res.ok === false || res.error) {
        throw new Error(str(res.error && res.error.message || res.error || '查詢失敗'));
      }
      var cols = res.columns || res.fields || res.cols || res.header || null;
      var rows = res.rows || res.data || res.values || res.result || res.records || null;
      if (isArr(rows) && rows.length > 0 && isObj(rows[0]) && !cols) {
        return normalizeResult(rows);
      }
      if (isArr(cols)) {
        out.columns = cols.map(function (c) {
          return typeof c === 'string'
            ? { name: c, type: '' }
            : { name: colName(c), type: str(c.type || c.dataType || '') };
        });
      }
      if (isArr(rows)) {
        out.rows = rows.map(function (r) {
          if (isArr(r)) return r.slice();
          if (isObj(r)) {
            if (out.columns.length === 0) {
              out.columns = Object.keys(r).map(function (k) {
                return { name: k, type: '' };
              });
            }
            return out.columns.map(function (c) {
              return r[c.name] === undefined ? null : r[c.name];
            });
          }
          return [r];
        });
      }
      if (out.columns.length === 0 && out.rows.length > 0) {
        out.columns = out.rows[0].map(function (_, idx) {
          return { name: 'col' + (idx + 1), type: '' };
        });
      }
      var aff = res.affected !== undefined ? res.affected
        : res.changes !== undefined ? res.changes
        : res.rowsAffected !== undefined ? res.rowsAffected
        : res.affectedRows !== undefined ? res.affectedRows : null;
      if (aff !== null && isFinite(Number(aff))) out.affected = Number(aff);
      if (res.message) out.message = str(res.message);
      if (res.lastInsertId !== undefined && res.lastInsertId !== null) {
        out.message += (out.message ? '；' : '') + 'lastInsertId = ' + res.lastInsertId;
      }
      return out;
    }
    out.message = str(res);
    return out;
  }

  function normalizeTables(list) {
    if (!isArr(list)) {
      if (isObj(list)) {
        return Object.keys(list).map(function (name) {
          var t = isObj(list[name]) ? list[name] : {};
          return normalizeTableEntry(Object.assign({ name: name }, t));
        });
      }
      return [];
    }
    return list.map(normalizeTableEntry).filter(function (t) { return t.name !== ''; });
  }

  function normalizeTableEntry(t) {
    if (typeof t === 'string') {
      return { name: t, type: 'table', rowCount: null, columns: [], sql: '' };
    }
    t = t || {};
    var type = str(t.type || t.kind || 'table').toLowerCase();
    if (type.indexOf('view') !== -1) type = 'view';
    else if (type.indexOf('index') !== -1) type = 'index';
    else type = 'table';
    var rc = t.rowCount !== undefined ? t.rowCount
      : t.rows !== undefined && typeof t.rows === 'number' ? t.rows
      : t.count !== undefined ? t.count
      : isArr(t.rows) ? t.rows.length
      : isArr(t.data) ? t.data.length : null;
    return {
      name: str(t.name || t.table || t.tableName || ''),
      type: type,
      rowCount: rc === null || !isFinite(Number(rc)) ? null : Number(rc),
      columns: normalizeColumns(t.columns || t.schema || t.fields || []),
      sql: str(t.sql || t.definition || t.createSql || t.query || '')
    };
  }

  function normalizeIndexes(list) {
    if (!isArr(list)) return [];
    return list.map(function (ix) {
      if (typeof ix === 'string') {
        return { name: ix, table: '', columns: [], unique: false };
      }
      ix = ix || {};
      var cols = ix.columns || ix.cols || ix.column || [];
      if (typeof cols === 'string') cols = cols.split(/\s*,\s*/);
      return {
        name: str(ix.name || ix.index || ''),
        table: str(ix.table || ix.tableName || ix.on || ''),
        columns: isArr(cols) ? cols.map(colName) : [],
        unique: !!ix.unique
      };
    }).filter(function (ix) { return ix.name !== ''; });
  }

  function normalizeFunctions(list) {
    var arr = list;
    if (typeof arr === 'function') {
      try { arr = arr(); } catch (e) { arr = []; }
    }
    if (isObj(arr)) {
      arr = Object.keys(arr).map(function (name) {
        var v = arr[name];
        return isObj(v) ? Object.assign({ name: name }, v) : { name: name };
      });
    }
    if (!isArr(arr)) return [];
    return arr.map(function (f) {
      if (typeof f === 'string') {
        return { name: f, signature: f + '(…)', description: '',
          example: '', category: '一般' };
      }
      f = f || {};
      var name = str(f.name || f.fn || f.function || '');
      return {
        name: name,
        signature: str(f.signature || f.sig || f.usage || (name + '(…)')),
        description: str(f.description || f.desc || f.help || f.summary || ''),
        example: str(f.example || f.sample || ''),
        category: str(f.category || f.group || f.type || '一般')
      };
    }).filter(function (f) { return f.name !== ''; })
      .sort(function (a, b) { return a.name.localeCompare(b.name); });
  }

  function normalizeStats(stats, tables, indexes) {
    var s = isObj(stats) ? stats : {};
    function pick(keys, fallback) {
      for (var i = 0; i < keys.length; i++) {
        if (s[keys[i]] !== undefined && isFinite(Number(s[keys[i]]))) {
          return Number(s[keys[i]]);
        }
      }
      return fallback;
    }
    var tbl = tables.filter(function (t) { return t.type === 'table'; });
    var views = tables.filter(function (t) { return t.type === 'view'; });
    var rowSum = 0;
    var rowKnown = false;
    tbl.forEach(function (t) {
      if (t.rowCount !== null) { rowSum += t.rowCount; rowKnown = true; }
    });
    return {
      tables: pick(['tables', 'tableCount', 'numTables'], tbl.length),
      views: pick(['views', 'viewCount', 'numViews'], views.length),
      indexes: pick(['indexes', 'indexCount', 'numIndexes'], indexes.length),
      rows: pick(['rows', 'totalRows', 'rowCount', 'numRows'],
        rowKnown ? rowSum : null),
      bytes: pick(['bytes', 'size', 'sizeBytes', 'dbSize'], null)
    };
  }

  /* EXPLAIN 結果正規化成樹：{op, detail, cost, rows, children[]} */
  function normalizePlan(plan) {
    if (plan === null || plan === undefined) return null;
    if (typeof plan === 'string') {
      var lines = plan.split('\n').filter(function (l) { return l.trim() !== ''; });
      if (lines.length === 0) return null;
      var root = { op: lines[0].trim(), detail: '', cost: null, rows: null, children: [] };
      var stack = [{ node: root, indent: indentOf(lines[0]) }];
      for (var i = 1; i < lines.length; i++) {
        var ind = indentOf(lines[i]);
        var node = { op: lines[i].trim(), detail: '', cost: null, rows: null, children: [] };
        while (stack.length > 1 && stack[stack.length - 1].indent >= ind) stack.pop();
        stack[stack.length - 1].node.children.push(node);
        stack.push({ node: node, indent: ind });
      }
      return root;
    }
    if (isArr(plan)) {
      if (plan.length === 0) return null;
      if (plan.every(function (p) { return typeof p === 'string'; })) {
        return normalizePlan(plan.join('\n'));
      }
      var kids = plan.map(normalizePlan).filter(Boolean);
      if (kids.length === 1) return kids[0];
      return { op: 'QUERY PLAN', detail: '', cost: null, rows: null, children: kids };
    }
    if (isObj(plan)) {
      var detailParts = [];
      ['detail', 'description', 'desc', 'table', 'index', 'condition',
        'filter', 'on', 'info'].forEach(function (k) {
        if (plan[k] !== undefined && plan[k] !== null && plan[k] !== '') {
          detailParts.push(k === 'detail' || k === 'description' || k === 'desc'
            ? str(plan[k]) : k + ': ' + str(plan[k]));
        }
      });
      var children = plan.children || plan.child || plan.inputs || plan.subplans || [];
      if (isObj(children)) children = [children];
      return {
        op: str(plan.op || plan.operation || plan.type || plan.node ||
          plan.nodeType || plan.name || '節點'),
        detail: detailParts.join(' · '),
        cost: plan.cost !== undefined ? plan.cost
          : plan.estimatedCost !== undefined ? plan.estimatedCost : null,
        rows: plan.rows !== undefined ? plan.rows
          : plan.estimatedRows !== undefined ? plan.estimatedRows
          : plan.rowEstimate !== undefined ? plan.rowEstimate : null,
        children: isArr(children) ? children.map(normalizePlan).filter(Boolean) : []
      };
    }
    return { op: str(plan), detail: '', cost: null, rows: null, children: [] };
  }

  function indentOf(line) {
    var m = str(line).match(/^[\s│|├└─]*/);
    return m ? m[0].length : 0;
  }

  function planToText(node, prefix, isLast, isRoot) {
    if (!node) return '';
    prefix = prefix || '';
    var label = node.op + (node.detail ? '  (' + node.detail + ')' : '');
    if (node.cost !== null && node.cost !== undefined) label += '  cost=' + node.cost;
    if (node.rows !== null && node.rows !== undefined) label += '  rows≈' + node.rows;
    var line = isRoot ? label : prefix + (isLast ? '└─ ' : '├─ ') + label;
    var lines = [line];
    var childPrefix = isRoot ? '' : prefix + (isLast ? '   ' : '│  ');
    (node.children || []).forEach(function (child, idx) {
      lines.push(planToText(child, childPrefix,
        idx === node.children.length - 1, false));
    });
    return lines.join('\n');
  }

  /* ---------- 排序與比較 ---------- */

  function compareValues(a, b) {
    if (a === null || a === undefined) {
      return (b === null || b === undefined) ? 0 : -1;
    }
    if (b === null || b === undefined) return 1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    if (typeof a === 'boolean' && typeof b === 'boolean') {
      return (a === b) ? 0 : a ? 1 : -1;
    }
    var na = Number(a);
    var nb = Number(b);
    if (isFinite(na) && isFinite(nb) &&
        trim(a) !== '' && trim(b) !== '' &&
        /^-?\d+(\.\d+)?$/.test(trim(a)) && /^-?\d+(\.\d+)?$/.test(trim(b))) {
      return na - nb;
    }
    return str(a).localeCompare(str(b), 'zh-Hant');
  }

  function sortRows(rows, colIdx, dir) {
    var copy = rows.map(function (r, i) { return { r: r, i: i }; });
    copy.sort(function (x, y) {
      var c = compareValues(x.r[colIdx], y.r[colIdx]);
      if (c === 0) return x.i - y.i;
      return dir === 'desc' ? -c : c;
    });
    return copy.map(function (x) { return x.r; });
  }

  /* ---------- DDL / DML 產生器 ---------- */

  var COLUMN_TYPES = ['INTEGER', 'REAL', 'TEXT', 'BOOLEAN', 'DATE',
    'DATETIME', 'BLOB', 'NUMERIC', 'VARCHAR(255)', 'DECIMAL(12,2)'];

  function buildCreateTableDDL(tableName, columns, ifNotExists) {
    var lines = [];
    var pkCols = columns.filter(function (c) { return c.pk; });
    columns.forEach(function (c) {
      var parts = ['  ' + quoteIdent(c.name) + ' ' + (c.type || 'TEXT')];
      if (c.pk && pkCols.length === 1) parts.push('PRIMARY KEY');
      if (c.notNull) parts.push('NOT NULL');
      if (c.unique && !c.pk) parts.push('UNIQUE');
      if (c.def !== null && c.def !== undefined && trim(c.def) !== '') {
        parts.push('DEFAULT ' + defaultLiteral(c.def, c.type));
      }
      if (c.fk && c.fk.table) {
        parts.push('REFERENCES ' + quoteIdent(c.fk.table) +
          (c.fk.column ? '(' + quoteIdent(c.fk.column) + ')' : ''));
      }
      lines.push(parts.join(' '));
    });
    if (pkCols.length > 1) {
      lines.push('  PRIMARY KEY (' +
        pkCols.map(function (c) { return quoteIdent(c.name); }).join(', ') + ')');
    }
    return 'CREATE TABLE ' + (ifNotExists ? 'IF NOT EXISTS ' : '') +
      quoteIdent(tableName) + ' (\n' + lines.join(',\n') + '\n);';
  }

  function defaultLiteral(def, type) {
    var t = trim(def);
    if (/^(null|true|false|current_timestamp|current_date)$/i.test(t)) {
      return t.toUpperCase();
    }
    if (/^-?\d+(\.\d+)?$/.test(t)) return t;
    if (t.charAt(0) === "'" && t.charAt(t.length - 1) === "'") return t;
    if (/INT|REAL|NUMERIC|DECIMAL/.test(str(type).toUpperCase()) &&
        isFinite(Number(t))) return t;
    return sqlLiteral(t);
  }

  function buildInsertSQL(tableName, columns, values) {
    return 'INSERT INTO ' + quoteIdent(tableName) + ' (' +
      columns.map(quoteIdent).join(', ') + ') VALUES (' +
      values.map(sqlLiteral).join(', ') + ');';
  }

  function buildUpdateSQL(tableName, setCol, setValue, pkCols, pkValues) {
    var where = pkCols.map(function (c, i) {
      return pkValues[i] === null || pkValues[i] === undefined
        ? quoteIdent(c) + ' IS NULL'
        : quoteIdent(c) + ' = ' + sqlLiteral(pkValues[i]);
    }).join(' AND ');
    return 'UPDATE ' + quoteIdent(tableName) + ' SET ' +
      quoteIdent(setCol) + ' = ' + sqlLiteral(setValue) +
      (where ? ' WHERE ' + where : '') + ';';
  }

  function buildDeleteSQL(tableName, pkCols, pkValues) {
    var where = pkCols.map(function (c, i) {
      return pkValues[i] === null || pkValues[i] === undefined
        ? quoteIdent(c) + ' IS NULL'
        : quoteIdent(c) + ' = ' + sqlLiteral(pkValues[i]);
    }).join(' AND ');
    return 'DELETE FROM ' + quoteIdent(tableName) +
      (where ? ' WHERE ' + where : '') + ';';
  }

  function templateSelect(table, columns) {
    var cols = columns && columns.length
      ? columns.map(function (c) { return quoteIdent(c.name); }).join(', ')
      : '*';
    return 'SELECT ' + cols + '\nFROM ' + quoteIdent(table) +
      '\n-- WHERE ...\nORDER BY 1\nLIMIT 100;';
  }

  function templateInsert(table, columns) {
    if (!columns || columns.length === 0) {
      return 'INSERT INTO ' + quoteIdent(table) + ' (...) VALUES (...);';
    }
    var names = columns.map(function (c) { return quoteIdent(c.name); });
    var vals = columns.map(function (c) {
      if (/INT|REAL|NUMERIC|DECIMAL/.test(str(c.type).toUpperCase())) return '0';
      if (/BOOL/.test(str(c.type).toUpperCase())) return 'TRUE';
      return "''";
    });
    return 'INSERT INTO ' + quoteIdent(table) + ' (\n  ' + names.join(',\n  ') +
      '\n) VALUES (\n  ' + vals.join(',\n  ') + '\n);';
  }

  function templateUpdate(table, columns) {
    var pk = (columns || []).filter(function (c) { return c.pk; });
    var sets = (columns || []).filter(function (c) { return !c.pk; });
    if (sets.length === 0) sets = columns || [];
    var setPart = sets.length
      ? sets.map(function (c) { return '  ' + quoteIdent(c.name) + ' = ?'; }).join(',\n')
      : '  "欄位" = ?';
    var wherePart = pk.length
      ? pk.map(function (c) { return quoteIdent(c.name) + ' = ?'; }).join(' AND ')
      : '/* 條件 */';
    return 'UPDATE ' + quoteIdent(table) + '\nSET\n' + setPart +
      '\nWHERE ' + wherePart + ';';
  }

  function templateDelete(table, columns) {
    var pk = (columns || []).filter(function (c) { return c.pk; });
    var wherePart = pk.length
      ? pk.map(function (c) { return quoteIdent(c.name) + ' = ?'; }).join(' AND ')
      : '/* 條件（小心：無 WHERE 會刪光整表） */';
    return 'DELETE FROM ' + quoteIdent(table) + '\nWHERE ' + wherePart + ';';
  }

  function templateCreateIndex(table, columns) {
    var col = columns && columns.length ? columns[0].name : '欄位';
    return 'CREATE INDEX ' + quoteIdent('idx_' + table + '_' + col) +
      '\nON ' + quoteIdent(table) + ' (' + quoteIdent(col) + ');';
  }

  /* CSV -> CREATE + INSERT 語句（分批多列 VALUES） */
  function csvToStatements(tableName, csvRows, opts) {
    opts = opts || {};
    if (!csvRows || csvRows.length === 0) return { ddl: '', inserts: [], columns: [] };
    var hasHeader = opts.hasHeader !== false;
    var header = hasHeader ? csvRows[0] : csvRows[0].map(function (_, i) {
      return 'col_' + (i + 1);
    });
    var dataRows = hasHeader ? csvRows.slice(1) : csvRows;
    var names = dedupeNames(header.map(function (h, i) {
      return sanitizeColumnName(h, i);
    }));
    var columns = names.map(function (name, idx) {
      var values = dataRows.map(function (r) { return r[idx]; });
      return { name: name, type: inferColumnType(values), pk: false,
        fk: null, notNull: false, unique: false, def: null };
    });
    var ddl = buildCreateTableDDL(tableName, columns, !!opts.ifNotExists);
    var batchSize = opts.batchSize || 50;
    var inserts = [];
    for (var start = 0; start < dataRows.length; start += batchSize) {
      var batch = dataRows.slice(start, start + batchSize);
      var valueRows = batch.map(function (r) {
        var vals = columns.map(function (c, idx) {
          var raw = r[idx] === undefined ? '' : r[idx];
          if (trim(raw) === '' || /^null$/i.test(trim(raw))) return 'NULL';
          return sqlLiteral(coerceInput(raw, c.type));
        });
        return '  (' + vals.join(', ') + ')';
      });
      inserts.push('INSERT INTO ' + quoteIdent(tableName) + ' (' +
        names.map(quoteIdent).join(', ') + ') VALUES\n' +
        valueRows.join(',\n') + ';');
    }
    return { ddl: ddl, inserts: inserts, columns: columns,
      rowCount: dataRows.length };
  }

  /* ---------- 備援語法高亮 / 格式化（sqlLexer 缺失時） ---------- */

  var SQL_KEYWORDS = ('SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE ' +
    'CREATE TABLE INDEX VIEW DROP ALTER ADD COLUMN PRIMARY KEY FOREIGN ' +
    'REFERENCES NOT NULL UNIQUE DEFAULT CHECK CONSTRAINT JOIN LEFT RIGHT ' +
    'INNER OUTER FULL CROSS ON GROUP BY ORDER HAVING LIMIT OFFSET UNION ALL ' +
    'DISTINCT AS AND OR IN IS BETWEEN LIKE EXISTS CASE WHEN THEN ELSE END ' +
    'BEGIN COMMIT ROLLBACK TRANSACTION EXPLAIN PRAGMA WITH RECURSIVE ' +
    'ASC DESC IF EXISTS REPLACE TEMP TEMPORARY TRIGGER RETURNING WINDOW ' +
    'OVER PARTITION ROWS RANGE').split(' ');
  var SQL_TYPES = ('INTEGER INT BIGINT SMALLINT REAL FLOAT DOUBLE TEXT ' +
    'VARCHAR CHAR BOOLEAN BOOL DATE DATETIME TIMESTAMP BLOB NUMERIC DECIMAL ' +
    'SERIAL').split(' ');
  var KEYWORD_SET = {};
  SQL_KEYWORDS.forEach(function (k) { KEYWORD_SET[k] = true; });
  var TYPE_SET = {};
  SQL_TYPES.forEach(function (k) { TYPE_SET[k] = true; });

  function fallbackHighlight(sql) {
    var src = str(sql);
    var tokens = [];
    var re = /(--[^\n]*)|(\/\*[\s\S]*?\*\/)|('(?:[^']|'')*')|("(?:[^"]|"")*")|(\b\d+(?:\.\d+)?\b)|(\?)|([A-Za-z_\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff]*)|(\s+)|(.)/g;
    var m;
    while ((m = re.exec(src)) !== null) {
      if (m[1] || m[2]) tokens.push({ text: m[0], cls: 'comment' });
      else if (m[3]) tokens.push({ text: m[0], cls: 'string' });
      else if (m[4]) tokens.push({ text: m[0], cls: 'ident' });
      else if (m[5]) tokens.push({ text: m[0], cls: 'number' });
      else if (m[6]) tokens.push({ text: m[0], cls: 'param' });
      else if (m[7]) {
        var up = m[7].toUpperCase();
        var rest = src.slice(re.lastIndex);
        if (KEYWORD_SET[up]) tokens.push({ text: m[0], cls: 'keyword' });
        else if (TYPE_SET[up]) tokens.push({ text: m[0], cls: 'type' });
        else if (up === 'TRUE' || up === 'FALSE' || up === 'NULL') {
          tokens.push({ text: m[0], cls: 'literal' });
        } else if (/^\s*\(/.test(rest)) tokens.push({ text: m[0], cls: 'function' });
        else tokens.push({ text: m[0], cls: 'ident' });
      } else if (m[8]) tokens.push({ text: m[0], cls: 'ws' });
      else if ('(),.;'.indexOf(m[0]) !== -1) tokens.push({ text: m[0], cls: 'punct' });
      else tokens.push({ text: m[0], cls: 'operator' });
    }
    return tokens;
  }

  function fallbackFormat(sql) {
    var stmts = splitStatements(sql);
    if (stmts.length === 0) return str(sql);
    return stmts.map(formatOne).join('\n\n');
  }

  function formatOne(stmt) {
    var s = stmt.replace(/\s+/g, ' ').trim();
    var breaks = ['SELECT', 'FROM', 'WHERE', 'GROUP BY', 'ORDER BY', 'HAVING',
      'LIMIT', 'OFFSET', 'LEFT JOIN', 'RIGHT JOIN', 'INNER JOIN', 'JOIN',
      'UNION ALL', 'UNION', 'VALUES', 'SET', 'RETURNING'];
    breaks.forEach(function (kw) {
      var re = new RegExp('\\s+(' + kw.replace(/ /g, '\\s+') + ')\\b', 'gi');
      s = s.replace(re, '\n$1');
    });
    s = s.replace(/,\s*/g, ', ');
    s = s.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
    if (s.charAt(s.length - 1) !== ';') s += ';';
    return s;
  }

  /* ---------- ER 圖版面 ---------- */

  var ER_BOX_W = 196;
  var ER_HEAD_H = 30;
  var ER_ROW_H = 21;
  var ER_MAX_COLS = 14;

  function erBoxHeight(colCount) {
    var shown = Math.min(colCount, ER_MAX_COLS);
    var extra = colCount > ER_MAX_COLS ? ER_ROW_H : 0;
    return ER_HEAD_H + shown * ER_ROW_H + extra + 4;
  }

  function erLayout(tables, existing) {
    existing = existing || {};
    var positions = {};
    var cols = Math.max(1, Math.ceil(Math.sqrt(tables.length)));
    var gapX = 84;
    var gapY = 56;
    var colHeights = [];
    tables.forEach(function (t, idx) {
      if (existing[t.name]) {
        positions[t.name] = { x: existing[t.name].x, y: existing[t.name].y };
        return;
      }
      var col = idx % cols;
      var y = colHeights[col] || 24;
      positions[t.name] = { x: 24 + col * (ER_BOX_W + gapX), y: y };
      colHeights[col] = y + erBoxHeight(t.columns.length) + gapY;
    });
    var width = 24 + cols * (ER_BOX_W + gapX);
    var height = 200;
    tables.forEach(function (t) {
      var p = positions[t.name];
      height = Math.max(height, p.y + erBoxHeight(t.columns.length) + 40);
      width = Math.max(width, p.x + ER_BOX_W + 40);
    });
    return { positions: positions, width: width, height: height };
  }

  function erEdges(tables) {
    var byName = {};
    tables.forEach(function (t) { byName[t.name.toLowerCase()] = t; });
    var edges = [];
    tables.forEach(function (t) {
      t.columns.forEach(function (c) {
        if (c.fk && c.fk.table) {
          var target = byName[str(c.fk.table).toLowerCase()];
          edges.push({
            fromTable: t.name,
            fromColumn: c.name,
            toTable: target ? target.name : c.fk.table,
            toColumn: c.fk.column || '',
            missing: !target
          });
        }
      });
    });
    return edges;
  }

  /* ---------- 查詢歷史 ---------- */

  function pushHistory(history, entry, cap) {
    cap = cap || 200;
    var list = isArr(history) ? history.slice() : [];
    var sql = trim(entry.sql);
    if (sql === '') return list;
    /* 連續相同查詢只保留最新一筆（星號保留） */
    var starred = !!entry.starred;
    list = list.filter(function (h, idx) {
      if (idx === 0 && trim(h.sql) === sql) {
        if (h.starred) starred = true;
        return false;
      }
      return true;
    });
    list.unshift({
      sql: entry.sql,
      time: entry.time || Date.now(),
      ok: entry.ok !== false,
      ms: entry.ms === undefined ? null : entry.ms,
      rows: entry.rows === undefined ? null : entry.rows,
      starred: starred
    });
    if (list.length > cap) {
      var kept = list.slice(0, cap);
      list.slice(cap).forEach(function (h) { if (h.starred) kept.push(h); });
      list = kept;
    }
    return list;
  }

  function filterHistory(history, query, onlyStarred) {
    var q = trim(query).toLowerCase();
    return (history || []).filter(function (h) {
      if (onlyStarred && !h.starred) return false;
      if (q && str(h.sql).toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
  }

  var SNIPPETS = [
    { name: '查詢前 100 列', sql: 'SELECT *\nFROM "資料表"\nLIMIT 100;' },
    { name: '分組統計', sql: 'SELECT "欄位", COUNT(*) AS n\nFROM "資料表"\nGROUP BY "欄位"\nORDER BY n DESC;' },
    { name: 'JOIN 兩表', sql: 'SELECT a.*, b.*\nFROM "表A" a\nJOIN "表B" b ON b."id" = a."b_id"\nLIMIT 100;' },
    { name: '新增資料', sql: 'INSERT INTO "資料表" ("欄位1", "欄位2")\nVALUES (?, ?);' },
    { name: '更新資料', sql: 'UPDATE "資料表"\nSET "欄位" = ?\nWHERE "id" = ?;' },
    { name: '刪除資料', sql: 'DELETE FROM "資料表"\nWHERE "id" = ?;' },
    { name: '建立資料表', sql: 'CREATE TABLE "新資料表" (\n  "id" INTEGER PRIMARY KEY,\n  "name" TEXT NOT NULL,\n  "created_at" DATETIME DEFAULT CURRENT_TIMESTAMP\n);' },
    { name: '建立索引', sql: 'CREATE INDEX "idx_表_欄位"\nON "資料表" ("欄位");' },
    { name: '建立檢視表', sql: 'CREATE VIEW "檢視表" AS\nSELECT * FROM "資料表" WHERE 1 = 1;' },
    { name: '條件彙總 CASE', sql: 'SELECT CASE WHEN "欄位" > 0 THEN \'正\' ELSE \'非正\' END AS 類別,\n       COUNT(*) AS n\nFROM "資料表"\nGROUP BY 類別;' },
    { name: '去重清單', sql: 'SELECT DISTINCT "欄位"\nFROM "資料表"\nORDER BY 1;' },
    { name: '子查詢', sql: 'SELECT *\nFROM "資料表"\nWHERE "id" IN (SELECT "id" FROM "另一表" WHERE 1 = 1);' }
  ];

  var SHORTCUTS = [
    ['Ctrl / Cmd + Enter', '執行查詢（有選取文字時只執行選取部分）'],
    ['F5', '執行查詢'],
    ['Ctrl / Cmd + Shift + Enter', '執行全部語句'],
    ['Ctrl / Cmd + S', '儲存 SQL 到虛擬檔案系統（.sql）'],
    ['Ctrl / Cmd + O', '開啟 .sql / .kdb.json 檔案'],
    ['Ctrl / Cmd + F', '在編輯器中尋找'],
    ['Ctrl / Cmd + /', '切換行註解'],
    ['Ctrl + Space', '自動完成（關鍵字 / 資料表 / 欄位 / 函數）'],
    ['Tab / Shift + Tab', '縮排 / 取消縮排'],
    ['Ctrl / Cmd + Shift + F', '格式化 SQL'],
    ['Ctrl / Cmd + E', 'EXPLAIN 執行計畫'],
    ['Ctrl / Cmd + + / −', '編輯器字體放大 / 縮小'],
    ['雙擊結果儲存格', '編輯該列（需有主鍵，產生 UPDATE）'],
    ['點擊欄位標題', '依該欄排序（升冪 → 降冪 → 取消）'],
    ['右鍵資料表', '結構操作選單（重新命名 / 刪除 / 範本…）'],
    ['Esc', '關閉選單 / 彈窗 / 自動完成']
  ];

  KOS.data.sqlUI = {
    escHtml: escHtml,
    fmtInt: fmtInt,
    fmtMs: fmtMs,
    fmtBytes: fmtBytes,
    fmtTime: fmtTime,
    fmtDateTime: fmtDateTime,
    relTime: relTime,
    isValidIdent: isValidIdent,
    quoteIdent: quoteIdent,
    sqlLiteral: sqlLiteral,
    coerceInput: coerceInput,
    displayValue: displayValue,
    valueKind: valueKind,
    splitStatements: splitStatements,
    stripComments: stripComments,
    firstKeyword: firstKeyword,
    isReadOnly: isReadOnly,
    isDDL: isDDL,
    countPlaceholders: countPlaceholders,
    parseParams: parseParams,
    parseCSV: parseCSV,
    toCSV: toCSV,
    toTSV: toTSV,
    rowsToObjects: rowsToObjects,
    inferColumnType: inferColumnType,
    sanitizeColumnName: sanitizeColumnName,
    normalizeResult: normalizeResult,
    normalizeTables: normalizeTables,
    normalizeColumns: normalizeColumns,
    normalizeIndexes: normalizeIndexes,
    normalizeFunctions: normalizeFunctions,
    normalizeStats: normalizeStats,
    normalizePlan: normalizePlan,
    planToText: planToText,
    compareValues: compareValues,
    sortRows: sortRows,
    buildCreateTableDDL: buildCreateTableDDL,
    buildInsertSQL: buildInsertSQL,
    buildUpdateSQL: buildUpdateSQL,
    buildDeleteSQL: buildDeleteSQL,
    templateSelect: templateSelect,
    templateInsert: templateInsert,
    templateUpdate: templateUpdate,
    templateDelete: templateDelete,
    templateCreateIndex: templateCreateIndex,
    csvToStatements: csvToStatements,
    fallbackHighlight: fallbackHighlight,
    fallbackFormat: fallbackFormat,
    erLayout: erLayout,
    erEdges: erEdges,
    erBoxHeight: erBoxHeight,
    pushHistory: pushHistory,
    filterHistory: filterHistory,
    COLUMN_TYPES: COLUMN_TYPES,
    SQL_KEYWORDS: SQL_KEYWORDS,
    SNIPPETS: SNIPPETS,
    SHORTCUTS: SHORTCUTS
  };

  /* 以下為 DOM / 應用註冊；Node 無 DOM 時到此為止 */
  if (typeof document === 'undefined' || !KOS.registerApp) return;

  /* ================================================================
     DOM 輔助
     ================================================================ */

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function btn(label, cls, title, onClick) {
    var b = el('button', 'data-btn' + (cls ? ' ' + cls : ''), label);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function storageGet(key, fallback) {
    try {
      if (KOS.storage && KOS.storage.get) return KOS.storage.get(key, fallback);
    } catch (e) { /* 忽略 */ }
    return fallback;
  }

  function storageSet(key, value) {
    try {
      if (KOS.storage && KOS.storage.set) KOS.storage.set(key, value);
    } catch (e) { /* 忽略 */ }
  }

  function notify(title, body, icon) {
    try {
      if (KOS.notify) KOS.notify(title, body, icon || '🗄️');
    } catch (e) { /* 忽略 */ }
  }

  function fsAvailable() {
    return !!(KOS.fs && KOS.fs.read && KOS.fs.write);
  }

  function fsWrite(path, content) {
    if (!fsAvailable()) throw new Error('虛擬檔案系統尚未就緒');
    var dir = path.replace(/\/[^/]*$/, '');
    if (dir && KOS.fs.mkdir) {
      try { KOS.fs.mkdir(dir, true); } catch (e) { /* 已存在 */ }
    }
    return KOS.fs.write(path, content);
  }

  function fsRead(path) {
    if (!fsAvailable()) throw new Error('虛擬檔案系統尚未就緒');
    return KOS.fs.read(path);
  }

  function fsList(path) {
    if (!KOS.fs || !KOS.fs.list) return [];
    try { return KOS.fs.list(path) || []; } catch (e) { return []; }
  }

  function downloadBlob(filename, content, mime) {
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
      return false;
    }
  }

  function copyText(text, done) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (done) done(ok);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        if (done) done(true);
      }, fallback);
    } else {
      fallback();
    }
  }

  function depsStatus() {
    var sql = KOS.data.sql || null;
    return {
      sql: sql,
      hasCreate: !!(sql && typeof sql.createDB === 'function'),
      lexer: KOS.data.sqlLexer || null,
      functions: KOS.data.sqlFunctions || null
    };
  }

  /* ================================================================
     應用主體
     ================================================================ */

  function openSqlApp(args, win) {
    args = args || {};
    var root = el('div', 'data-root');
    win.body.appendChild(root);

    var S = {
      db: null,
      dbName: '未命名資料庫',
      dbPath: '',
      dirty: false,
      tables: [],
      indexes: [],
      stats: null,
      expanded: {},
      selectedTable: '',
      currentTable: '',
      currentColumns: [],
      result: null,
      resultSets: [],
      resultIndex: 0,
      sortCol: -1,
      sortDir: '',
      page: 0,
      pageSize: 100,
      lastMs: null,
      lastSql: '',
      history: storageGet('data-sql-history', []) || [],
      logLines: [],
      view: 'query',
      erPositions: {},
      erZoom: 1,
      fontSize: Number(storageGet('data-sql-fontsize', 13)) || 13,
      rightPanel: '',
      bottomTab: 'result',
      plan: null,
      selCell: null,
      destroyed: false
    };
    if (!isArr(S.history)) S.history = [];

    /* ---------- 版面骨架 ---------- */
    var toolbar = el('div', 'data-toolbar');
    var bannerHost = el('div');
    var main = el('div', 'data-main');
    var statusbar = el('div', 'data-statusbar');
    root.appendChild(toolbar);
    root.appendChild(bannerHost);
    root.appendChild(main);
    root.appendChild(statusbar);

    var side = el('div', 'data-side');
    var center = el('div', 'data-center');
    var right = el('div', 'data-right');
    right.style.display = 'none';
    main.appendChild(side);
    main.appendChild(center);
    main.appendChild(right);

    /* 左：結構瀏覽器 */
    var sideHead = el('div', 'data-panel-head');
    sideHead.appendChild(el('span', '', '🗂️ 資料庫結構'));
    sideHead.appendChild(el('span', 'data-spacer'));
    var refreshBtn = btn('⟳', 'data-btn-sm data-icon-btn', '重新整理結構', function () {
      refreshSchema(true);
    });
    var collapseBtn = btn('⇤', 'data-btn-sm data-icon-btn', '全部收合', function () {
      S.expanded = {};
      renderTree();
    });
    sideHead.appendChild(refreshBtn);
    sideHead.appendChild(collapseBtn);
    var sideSearch = el('div', 'data-side-search');
    var treeFilter = el('input', 'data-input');
    treeFilter.type = 'search';
    treeFilter.placeholder = '篩選資料表 / 欄位…';
    treeFilter.addEventListener('input', renderTree);
    sideSearch.appendChild(treeFilter);
    var treeHost = el('div', 'data-tree');
    side.appendChild(sideHead);
    side.appendChild(sideSearch);
    side.appendChild(treeHost);

    /* 中：編輯器 + 結果（ER 圖時整區切換） */
    var queryView = el('div', 'data-center');
    queryView.style.flex = '1';
    var erView = el('div', 'data-er-wrap');
    erView.style.display = 'none';
    center.appendChild(queryView);
    center.appendChild(erView);

    var editorWrap = el('div', 'data-editor-wrap');
    editorWrap.style.flex = '0 0 42%';
    var editorBar = el('div', 'data-editor-bar');
    var editorBox = el('div', 'data-editor');
    var gutter = el('div', 'data-gutter');
    var editorScroll = el('div', 'data-editor-scroll');
    var hlPre = el('pre', 'data-editor-hl');
    var hlCode = el('code');
    hlPre.appendChild(hlCode);
    var ta = el('textarea', 'data-editor-ta');
    ta.spellcheck = false;
    ta.placeholder = '-- 在此輸入 SQL，按 Ctrl+Enter 執行\nSELECT * FROM ...;';
    ta.setAttribute('aria-label', 'SQL 編輯器');
    editorScroll.appendChild(hlPre);
    editorScroll.appendChild(ta);
    editorBox.appendChild(gutter);
    editorBox.appendChild(editorScroll);
    var findBar = el('div', 'data-findbar');
    findBar.style.display = 'none';
    editorWrap.appendChild(editorBar);
    editorWrap.appendChild(editorBox);
    editorWrap.appendChild(findBar);

    var splitH = el('div', 'data-split-h');
    splitH.title = '拖曳調整編輯器高度';

    var bottom = el('div', 'data-results');
    var bottomTabs = el('div', 'data-tabs');
    var bottomBody = el('div');
    bottomBody.style.flex = '1';
    bottomBody.style.minHeight = '0';
    bottomBody.style.display = 'flex';
    bottomBody.style.flexDirection = 'column';
    bottom.appendChild(bottomTabs);
    bottom.appendChild(bottomBody);

    queryView.appendChild(editorWrap);
    queryView.appendChild(splitH);
    queryView.appendChild(bottom);

    /* 底部分頁內容容器 */
    var resultPane = el('div', 'data-results');
    var consolePane = el('div', 'data-results');
    consolePane.style.display = 'none';
    var planPane = el('div', 'data-results');
    planPane.style.display = 'none';
    bottomBody.appendChild(resultPane);
    bottomBody.appendChild(consolePane);
    bottomBody.appendChild(planPane);

    var resultBar = el('div', 'data-result-bar');
    var gridWrap = el('div', 'data-grid-wrap');
    resultPane.appendChild(resultBar);
    resultPane.appendChild(gridWrap);

    var consoleBar = el('div', 'data-result-bar');
    var consoleHost = el('div', 'data-console');
    consolePane.appendChild(consoleBar);
    consolePane.appendChild(consoleHost);

    var planBar = el('div', 'data-result-bar');
    var planHost = el('div', 'data-plan');
    planPane.appendChild(planBar);
    planPane.appendChild(planHost);

    /* 右：歷史 / 函數 */
    var rightHead = el('div', 'data-panel-head');
    var rightTitle = el('span', '', '歷史紀錄');
    rightHead.appendChild(rightTitle);
    rightHead.appendChild(el('span', 'data-spacer'));
    rightHead.appendChild(btn('✕', 'data-btn-sm data-icon-btn', '關閉面板', function () {
      setRightPanel('');
    }));
    var rightSearch = el('div', 'data-side-search');
    var rightFilter = el('input', 'data-input');
    rightFilter.type = 'search';
    rightFilter.placeholder = '搜尋…';
    rightSearch.appendChild(rightFilter);
    var rightList = el('div', 'data-list');
    var rightDetail = el('div', 'data-fn-detail');
    rightDetail.style.display = 'none';
    right.appendChild(rightHead);
    right.appendChild(rightSearch);
    right.appendChild(rightList);
    right.appendChild(rightDetail);
    rightFilter.addEventListener('input', function () {
      if (S.rightPanel === 'history') renderHistory();
      else if (S.rightPanel === 'functions') renderFunctions();
    });

    /* ---------- 工具列 ---------- */
    var dbNameLabel = el('span', 'data-title', '🗄️ ' + S.dbName);
    toolbar.appendChild(dbNameLabel);
    toolbar.appendChild(el('span', 'data-sep'));
    toolbar.appendChild(btn('📄 新建', '', '建立新的空白資料庫', newDatabase));
    toolbar.appendChild(btn('📂 開啟', '', '開啟 .kdb.json 資料庫或 .sql 檔案 (Ctrl+O)',
      function () { openFileDialog(); }));
    toolbar.appendChild(btn('💾 儲存', '', '儲存資料庫為 .kdb.json 到虛擬檔案系統',
      function () { saveDatabaseDialog(); }));
    toolbar.appendChild(el('span', 'data-sep'));
    var demoBtn = btn('🧪 示範資料庫', '', '載入內建示範資料（示意資料）', seedDemo);
    toolbar.appendChild(demoBtn);
    toolbar.appendChild(btn('➕ 資料表', '', '建立資料表精靈', createTableWizard));
    toolbar.appendChild(btn('⬆️ 匯入 CSV', '', '把 CSV 匯入成資料表', importCsvDialog));
    toolbar.appendChild(el('span', 'data-sep'));
    var erToggleBtn = btn('🕸️ ER 圖', '', '切換 ER 關係圖檢視', function () {
      setView(S.view === 'er' ? 'query' : 'er');
    });
    var histToggleBtn = btn('🕘 歷史', '', '查詢歷史紀錄', function () {
      setRightPanel(S.rightPanel === 'history' ? '' : 'history');
    });
    var fnToggleBtn = btn('ƒx 函數', '', 'SQL 函數說明', function () {
      setRightPanel(S.rightPanel === 'functions' ? '' : 'functions');
    });
    toolbar.appendChild(erToggleBtn);
    toolbar.appendChild(histToggleBtn);
    toolbar.appendChild(fnToggleBtn);
    toolbar.appendChild(el('span', 'data-spacer'));
    toolbar.appendChild(btn('⌨️ 快捷鍵', '', '鍵盤快捷鍵說明', shortcutsDialog));
    toolbar.appendChild(btn('☰', 'data-icon-btn', '更多操作', function (ev) {
      showMenu(ev.clientX, ev.clientY, [
        { label: '資料庫統計', icon: '📊', action: showStatsDialog },
        { label: '匯出全部結構 (DDL)', icon: '🏗️', action: exportSchemaDdl },
        { label: '清空全部資料表…', icon: '🧹', action: truncateAllDialog },
        { sep: true },
        { label: '切換結構面板', icon: '🗂️', action: toggleSide },
        { label: '在檔案總管開啟 Documents', icon: '📁', action: function () {
          if (KOS.openApp) KOS.openApp('files', { path: '~/Documents' });
        } },
        { sep: true },
        { label: '關於 SQL 資料庫', icon: 'ℹ️', action: aboutDialog }
      ]);
    }));

    /* ---------- 編輯器工具列 ---------- */
    var runBtn = btn('▶ 執行', 'data-btn-primary', '執行查詢 (Ctrl+Enter / F5)',
      function () { runEditor(false); });
    var runAllBtn = btn('⏩ 全部', '', '執行全部語句 (Ctrl+Shift+Enter)',
      function () { runEditor(true); });
    var explainBtn = btn('🔍 計畫', '', 'EXPLAIN 執行計畫 (Ctrl+E)', explainCurrent);
    var formatBtn = btn('✨ 格式化', '', '格式化 SQL (Ctrl+Shift+F)', formatEditor);
    var snippetBtn = btn('🧩 範本', '', '插入 SQL 範本', function (ev) {
      showMenu(ev.clientX, ev.clientY, SNIPPETS.map(function (sn) {
        return { label: sn.name, action: function () { setEditorText(sn.sql, true); } };
      }));
    });
    var saveSqlBtn = btn('💾 .sql', '', '儲存 SQL 到虛擬檔案系統 (Ctrl+S)',
      saveSqlDialog);
    var clearBtn = btn('🗑️ 清除', '', '清除編輯器內容', function () {
      setEditorText('', true);
      ta.focus();
    });
    editorBar.appendChild(runBtn);
    editorBar.appendChild(runAllBtn);
    editorBar.appendChild(explainBtn);
    editorBar.appendChild(el('span', 'data-sep'));
    editorBar.appendChild(formatBtn);
    editorBar.appendChild(snippetBtn);
    editorBar.appendChild(saveSqlBtn);
    editorBar.appendChild(clearBtn);
    editorBar.appendChild(el('span', 'data-spacer'));
    var paramsLabel = el('span', 'data-hint', '參數 ?：');
    var paramsInput = el('input', 'data-input');
    paramsInput.style.width = '170px';
    paramsInput.placeholder = '例：1, \'文字\' 或 [1, "x"]';
    paramsInput.title = '查詢中 ? 佔位符的參數值，逗號分隔或 JSON 陣列';
    editorBar.appendChild(paramsLabel);
    editorBar.appendChild(paramsInput);
    editorBar.appendChild(btn('A−', 'data-btn-sm', '字體縮小', function () {
      setFontSize(S.fontSize - 1);
    }));
    editorBar.appendChild(btn('A+', 'data-btn-sm', '字體放大', function () {
      setFontSize(S.fontSize + 1);
    }));

    /* 尋找列 */
    var findInput = el('input', 'data-input');
    findInput.placeholder = '在編輯器中尋找…';
    var findInfo = el('span', 'data-hint', '');
    findBar.appendChild(el('span', '', '🔎'));
    findBar.appendChild(findInput);
    findBar.appendChild(btn('下一個', 'data-btn-sm', '尋找下一個 (Enter)', function () {
      findNext(1);
    }));
    findBar.appendChild(btn('上一個', 'data-btn-sm', '尋找上一個', function () {
      findNext(-1);
    }));
    findBar.appendChild(findInfo);
    findBar.appendChild(btn('✕', 'data-btn-sm data-icon-btn', '關閉尋找列', function () {
      findBar.style.display = 'none';
      ta.focus();
    }));
    findInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); findNext(ev.shiftKey ? -1 : 1); }
      if (ev.key === 'Escape') { findBar.style.display = 'none'; ta.focus(); }
    });

    /* ---------- 底部分頁 ---------- */
    var tabDefs = [
      { id: 'result', label: '📋 結果' },
      { id: 'console', label: '💬 訊息' },
      { id: 'plan', label: '🌳 執行計畫' }
    ];
    var tabBtns = {};
    tabDefs.forEach(function (def) {
      var b = el('button', 'data-tab', def.label);
      b.type = 'button';
      b.addEventListener('click', function () { setBottomTab(def.id); });
      tabBtns[def.id] = b;
      bottomTabs.appendChild(b);
    });
    var resultCountBadge = el('span', 'data-tab-count', '');
    resultCountBadge.style.display = 'none';
    tabBtns.result.appendChild(resultCountBadge);
    var consoleCountBadge = el('span', 'data-tab-count', '');
    consoleCountBadge.style.display = 'none';
    tabBtns.console.appendChild(consoleCountBadge);
    bottomTabs.appendChild(el('span', 'data-spacer'));
    var bottomHint = el('span', 'data-hint', '雙擊儲存格可編輯（需主鍵）');
    bottomHint.style.alignSelf = 'center';
    bottomHint.style.paddingRight = '6px';
    bottomTabs.appendChild(bottomHint);

    function setBottomTab(id) {
      S.bottomTab = id;
      tabDefs.forEach(function (def) {
        tabBtns[def.id].classList.toggle('data-on', def.id === id);
      });
      resultPane.style.display = id === 'result' ? '' : 'none';
      consolePane.style.display = id === 'console' ? '' : 'none';
      planPane.style.display = id === 'plan' ? '' : 'none';
      if (id === 'console') consoleHost.scrollTop = consoleHost.scrollHeight;
    }

    function setView(view) {
      S.view = view;
      queryView.style.display = view === 'er' ? 'none' : '';
      erView.style.display = view === 'er' ? '' : 'none';
      erToggleBtn.classList.toggle('data-on', view === 'er');
      if (view === 'er') renderER();
    }

    function setRightPanel(panel) {
      S.rightPanel = panel;
      right.style.display = panel ? '' : 'none';
      histToggleBtn.classList.toggle('data-on', panel === 'history');
      fnToggleBtn.classList.toggle('data-on', panel === 'functions');
      rightFilter.value = '';
      rightDetail.style.display = 'none';
      if (panel === 'history') {
        rightTitle.textContent = '🕘 查詢歷史';
        rightFilter.placeholder = '搜尋歷史查詢…';
        renderHistory();
      } else if (panel === 'functions') {
        rightTitle.textContent = 'ƒx SQL 函數';
        rightFilter.placeholder = '搜尋函數名稱 / 說明…';
        renderFunctions();
      }
    }

    function toggleSide() {
      if (root.clientWidth <= 640) side.classList.toggle('data-side-open');
      else side.style.display = side.style.display === 'none' ? '' : 'none';
    }

    /* ---------- 訊息主控台 ---------- */
    function log(level, text) {
      var entry = { time: Date.now(), level: level, text: str(text) };
      S.logLines.push(entry);
      if (S.logLines.length > 500) S.logLines.splice(0, S.logLines.length - 500);
      var line = el('div', 'data-log-line');
      line.appendChild(el('span', 'data-log-time', fmtTime(entry.time)));
      var body = el('span', 'data-log-' + level, entry.text);
      line.appendChild(body);
      consoleHost.appendChild(line);
      while (consoleHost.childNodes.length > 500) {
        consoleHost.removeChild(consoleHost.firstChild);
      }
      consoleCountBadge.textContent = String(S.logLines.length);
      consoleCountBadge.style.display = '';
      if (S.bottomTab === 'console') {
        consoleHost.scrollTop = consoleHost.scrollHeight;
      }
    }

    consoleBar.appendChild(el('span', '', '執行訊息與錯誤會顯示在這裡'));
    consoleBar.appendChild(el('span', 'data-spacer'));
    consoleBar.appendChild(btn('📋 複製全部', 'data-btn-sm', '', function () {
      var text = S.logLines.map(function (l) {
        return '[' + fmtTime(l.time) + '] ' + l.text;
      }).join('\n');
      copyText(text, function (ok) {
        log(ok ? 'ok' : 'warn', ok ? '已複製全部訊息' : '複製失敗');
      });
    }));
    consoleBar.appendChild(btn('🗑️ 清除', 'data-btn-sm', '', function () {
      S.logLines = [];
      clear(consoleHost);
      consoleCountBadge.style.display = 'none';
    }));

    planBar.appendChild(el('span', '', 'EXPLAIN 執行計畫（樹狀）'));
    planBar.appendChild(el('span', 'data-spacer'));
    planBar.appendChild(btn('📋 複製文字版', 'data-btn-sm', '', function () {
      if (!S.plan) { log('warn', '尚無執行計畫'); return; }
      copyText(planToText(S.plan, '', true, true), function (ok) {
        log(ok ? 'ok' : 'warn', ok ? '已複製執行計畫' : '複製失敗');
      });
    }));
    planBar.appendChild(btn('🔍 重新分析目前查詢', 'data-btn-sm', '', explainCurrent));

    /* ---------- 橫幅（缺依賴 / 提示） ---------- */
    function showBanner(kind, text, actions) {
      clear(bannerHost);
      if (!text) return;
      var banner = el('div', 'data-banner' +
        (kind === 'err' ? ' data-banner-err' : kind === 'info' ? ' data-banner-info' : ''));
      banner.appendChild(el('span', '', kind === 'err' ? '⛔' : kind === 'info' ? 'ℹ️' : '⚠️'));
      var msg = el('span', '', text);
      msg.style.flex = '1';
      banner.appendChild(msg);
      (actions || []).forEach(function (a) {
        banner.appendChild(btn(a.label, 'data-btn-sm data-btn-ghost', '', a.action));
      });
      banner.appendChild(btn('✕', 'data-btn-sm data-icon-btn', '關閉', function () {
        clear(bannerHost);
      }));
      bannerHost.appendChild(banner);
    }

    /* ---------- 彈窗與選單 ---------- */
    function openModal(title, buildBody, opts) {
      opts = opts || {};
      var overlay = el('div', 'data-modal-overlay');
      var modal = el('div', 'data-modal' + (opts.wide ? ' data-modal-wide' : ''));
      var head = el('div', 'data-modal-head');
      head.appendChild(el('span', '', title));
      head.appendChild(el('span', 'data-spacer'));
      var body = el('div', 'data-modal-body');
      var foot = el('div', 'data-modal-foot');
      modal.appendChild(head);
      modal.appendChild(body);
      modal.appendChild(foot);
      overlay.appendChild(modal);
      root.appendChild(overlay);
      var closed = false;
      function close() {
        if (closed) return;
        closed = true;
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        document.removeEventListener('keydown', onKey, true);
        if (opts.onClose) opts.onClose();
      }
      function onKey(ev) {
        if (ev.key === 'Escape') { ev.stopPropagation(); close(); }
      }
      document.addEventListener('keydown', onKey, true);
      overlay.addEventListener('mousedown', function (ev) {
        if (ev.target === overlay && !opts.sticky) close();
      });
      head.appendChild(btn('✕', 'data-btn-sm data-icon-btn', '關閉 (Esc)', close));
      var api = { body: body, foot: foot, close: close,
        addButton: function (label, cls, action) {
          var b = btn(label, cls || '', '', function () { action(close); });
          foot.appendChild(b);
          return b;
        } };
      buildBody(api);
      var firstInput = body.querySelector('input, textarea, select');
      if (firstInput) setTimeout(function () { firstInput.focus(); }, 30);
      return api;
    }

    function confirmDialog(title, message, confirmLabel, danger, onConfirm) {
      openModal(title, function (api) {
        var p = el('p', '', message);
        p.style.whiteSpace = 'pre-wrap';
        api.body.appendChild(p);
        api.addButton('取消', '', function (close) { close(); });
        api.addButton(confirmLabel || '確定',
          danger ? 'data-btn-danger' : 'data-btn-primary',
          function (close) { close(); onConfirm(); });
      });
    }

    function promptDialog(title, label, initial, hint, onSubmit) {
      openModal(title, function (api) {
        var field = el('div', 'data-field');
        field.appendChild(el('label', '', label));
        var input = el('input', 'data-input');
        input.value = initial || '';
        field.appendChild(input);
        api.body.appendChild(field);
        if (hint) api.body.appendChild(el('p', 'data-hint', hint));
        function submit(close) {
          var v = input.value.trim();
          if (v === '') { input.focus(); return; }
          close();
          onSubmit(v);
        }
        input.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter') submit(api.close);
        });
        api.addButton('取消', '', function (close) { close(); });
        api.addButton('確定', 'data-btn-primary', submit);
        setTimeout(function () { input.select(); }, 40);
      });
    }

    var openMenuEl = null;
    function closeMenu() {
      if (openMenuEl && openMenuEl.parentNode) {
        openMenuEl.parentNode.removeChild(openMenuEl);
      }
      openMenuEl = null;
      document.removeEventListener('mousedown', menuOutside, true);
    }
    function menuOutside(ev) {
      if (openMenuEl && !openMenuEl.contains(ev.target)) closeMenu();
    }
    function showMenu(clientX, clientY, items) {
      closeMenu();
      var menu = el('div', 'data-menu');
      items.forEach(function (item) {
        if (item.sep) { menu.appendChild(el('div', 'data-menu-sep')); return; }
        if (item.head) {
          menu.appendChild(el('div', 'data-menu-head', item.head));
          return;
        }
        var row = el('div', 'data-menu-item' + (item.danger ? ' data-danger' : ''));
        if (item.icon) row.appendChild(el('span', '', item.icon));
        row.appendChild(el('span', '', item.label));
        if (item.key) row.appendChild(el('span', 'data-menu-key', item.key));
        row.addEventListener('click', function () {
          closeMenu();
          if (item.action) item.action();
        });
        menu.appendChild(row);
      });
      root.appendChild(menu);
      var rootRect = root.getBoundingClientRect();
      var x = clientX - rootRect.left;
      var y = clientY - rootRect.top;
      menu.style.left = Math.max(4, Math.min(x, root.clientWidth - menu.offsetWidth - 6)) + 'px';
      menu.style.top = Math.max(4, Math.min(y, root.clientHeight - menu.offsetHeight - 6)) + 'px';
      openMenuEl = menu;
      setTimeout(function () {
        document.addEventListener('mousedown', menuOutside, true);
      }, 0);
      return menu;
    }

    /* ---------- 狀態列 ---------- */
    function renderStatus() {
      clear(statusbar);
      var dbSpan = el('span', 'data-status-item');
      dbSpan.appendChild(el('span',
        S.dirty ? 'data-dirty-dot' : 'data-clean-dot'));
      var nameSpan = el('span', 'data-status-db', S.dbName);
      dbSpan.appendChild(nameSpan);
      if (S.dirty) dbSpan.appendChild(el('span', '', '（未儲存）'));
      statusbar.appendChild(dbSpan);
      var st = S.stats;
      if (st) {
        statusbar.appendChild(el('span', 'data-status-item',
          '資料表 ' + fmtInt(st.tables) + ' · 檢視表 ' + fmtInt(st.views) +
          ' · 索引 ' + fmtInt(st.indexes)));
        statusbar.appendChild(el('span', 'data-status-item',
          '總列數 ' + (st.rows === null ? '—' : fmtInt(st.rows))));
        if (st.bytes !== null && st.bytes !== undefined) {
          statusbar.appendChild(el('span', 'data-status-item',
            '大小 ' + fmtBytes(st.bytes)));
        }
      }
      if (S.lastMs !== null) {
        statusbar.appendChild(el('span', 'data-status-item',
          '上次查詢 ' + fmtMs(S.lastMs)));
      }
      statusbar.appendChild(el('span', 'data-spacer'));
      var cursorSpan = el('span', 'data-status-item', '');
      cursorSpan.id = '';
      cursorSpan.setAttribute('data-role', 'cursor');
      statusbar.appendChild(cursorSpan);
      statusbar.appendChild(el('span', 'data-status-item',
        S.dbPath || '本機記憶體資料庫'));
      updateCursorStatus();
      dbNameLabel.textContent = '🗄️ ' + S.dbName;
      if (win.setTitle) {
        win.setTitle('SQL 資料庫 — ' + S.dbName + (S.dirty ? ' •' : ''));
      }
    }

    function updateCursorStatus() {
      var span = statusbar.querySelector('[data-role="cursor"]');
      if (!span) return;
      var pos = ta.selectionStart || 0;
      var before = ta.value.slice(0, pos);
      var line = before.split('\n').length;
      var col = pos - before.lastIndexOf('\n');
      var sel = Math.abs((ta.selectionEnd || 0) - pos);
      span.textContent = '第 ' + line + ' 行，第 ' + col + ' 欄' +
        (sel > 0 ? '（已選取 ' + sel + ' 字）' : '');
    }

    function markDirty(dirty) {
      S.dirty = dirty !== false;
      renderStatus();
      if (S.dirty) persistLastDbSoon();
    }

    /* ---------- 編輯器核心 ---------- */
    function setFontSize(size) {
      S.fontSize = Math.max(10, Math.min(22, size));
      [ta, hlPre, gutter].forEach(function (node) {
        node.style.fontSize = S.fontSize + 'px';
      });
      storageSet('data-sql-fontsize', S.fontSize);
      syncEditorScroll();
    }

    function highlightTokens(sql) {
      var deps = depsStatus();
      if (deps.lexer && typeof deps.lexer.highlight === 'function') {
        try {
          var toks = deps.lexer.highlight(sql);
          if (isArr(toks) && toks.length > 0) return toks;
          if (isArr(toks) && sql === '') return toks;
        } catch (e) { /* 落入備援 */ }
      }
      return fallbackHighlight(sql);
    }

    function renderHighlight() {
      var sql = ta.value;
      var tokens = highlightTokens(sql);
      var html = '';
      tokens.forEach(function (tok) {
        var text = typeof tok === 'string' ? tok : str(tok.text);
        var cls = typeof tok === 'string' ? '' : str(tok.cls || tok.type || '');
        cls = cls.replace(/[^A-Za-z0-9_-]/g, '');
        if (cls && cls !== 'ws') {
          html += '<span class="data-tok-' + cls + '">' + escHtml(text) + '</span>';
        } else {
          html += escHtml(text);
        }
      });
      /* 結尾換行需要補一個空格，高度才對得齊 */
      if (sql.slice(-1) === '\n' || sql === '') html += ' ';
      hlCode.innerHTML = html;
      renderGutter();
      updateParamsHint();
    }

    function renderGutter() {
      var lines = ta.value.split('\n').length;
      var pos = ta.selectionStart || 0;
      var curLine = ta.value.slice(0, pos).split('\n').length;
      var html = '';
      for (var i = 1; i <= lines; i++) {
        html += (i === curLine
          ? '<span class="data-gutter-cur">' + i + '</span>'
          : String(i)) + '\n';
      }
      gutter.innerHTML = html;
      gutter.scrollTop = ta.scrollTop;
    }

    function syncEditorScroll() {
      hlPre.scrollTop = ta.scrollTop;
      hlPre.scrollLeft = ta.scrollLeft;
      hlCode.style.transform =
        'translate(' + (-ta.scrollLeft) + 'px,' + (-ta.scrollTop) + 'px)';
      gutter.scrollTop = ta.scrollTop;
    }

    function updateParamsHint() {
      var n = countPlaceholders(ta.value);
      paramsLabel.textContent = n > 0 ? '參數 ? × ' + n + '：' : '參數 ?：';
      paramsLabel.style.color = n > 0 ? '#fdba74' : '';
      paramsInput.placeholder = n > 0
        ? '需要 ' + n + ' 個參數，逗號分隔'
        : '例：1, \'文字\' 或 [1, "x"]';
    }

    var draftTimer = null;
    ta.addEventListener('input', function () {
      renderHighlight();
      syncEditorScroll();
      updateCursorStatus();
      clearTimeout(draftTimer);
      draftTimer = setTimeout(function () {
        storageSet('data-sql-draft', ta.value);
      }, 600);
    });
    ta.addEventListener('scroll', syncEditorScroll);
    ta.addEventListener('keyup', function () {
      renderGutter();
      updateCursorStatus();
    });
    ta.addEventListener('click', function () {
      renderGutter();
      updateCursorStatus();
      hideAutocomplete();
    });
    ta.addEventListener('select', updateCursorStatus);

    function setEditorText(text, focus) {
      ta.value = text;
      renderHighlight();
      syncEditorScroll();
      updateCursorStatus();
      storageSet('data-sql-draft', text);
      if (focus) {
        ta.focus();
        ta.setSelectionRange(text.length, text.length);
      }
    }

    function insertAtCursor(text) {
      var start = ta.selectionStart || 0;
      var end = ta.selectionEnd || 0;
      ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
      var pos = start + text.length;
      ta.setSelectionRange(pos, pos);
      renderHighlight();
      syncEditorScroll();
      ta.focus();
    }

    function selectedText() {
      var start = ta.selectionStart || 0;
      var end = ta.selectionEnd || 0;
      return start === end ? '' : ta.value.slice(start, end);
    }

    function formatEditor() {
      var deps = depsStatus();
      var src = selectedText() || ta.value;
      if (trim(src) === '') { log('warn', '編輯器是空的，沒什麼好格式化的'); return; }
      var formatted = null;
      if (deps.lexer && typeof deps.lexer.format === 'function') {
        try { formatted = deps.lexer.format(src); } catch (e) { formatted = null; }
      }
      if (typeof formatted !== 'string' || trim(formatted) === '') {
        formatted = fallbackFormat(src);
      }
      if (selectedText()) {
        var start = ta.selectionStart;
        var end = ta.selectionEnd;
        ta.value = ta.value.slice(0, start) + formatted + ta.value.slice(end);
        ta.setSelectionRange(start, start + formatted.length);
        renderHighlight();
        syncEditorScroll();
      } else {
        setEditorText(formatted, true);
      }
      log('info', '已格式化 SQL');
    }

    function toggleComment() {
      var start = ta.selectionStart || 0;
      var end = ta.selectionEnd || 0;
      var value = ta.value;
      var lineStart = value.lastIndexOf('\n', start - 1) + 1;
      var lineEnd = value.indexOf('\n', end);
      if (lineEnd === -1) lineEnd = value.length;
      var block = value.slice(lineStart, lineEnd);
      var lines = block.split('\n');
      var allCommented = lines.every(function (l) {
        return l.trim() === '' || /^\s*--/.test(l);
      });
      var next = lines.map(function (l) {
        if (l.trim() === '') return l;
        return allCommented ? l.replace(/^(\s*)--\s?/, '$1') : '-- ' + l;
      }).join('\n');
      ta.value = value.slice(0, lineStart) + next + value.slice(lineEnd);
      ta.setSelectionRange(lineStart, lineStart + next.length);
      renderHighlight();
      syncEditorScroll();
      ta.focus();
    }

    function indentSelection(outdent) {
      var start = ta.selectionStart || 0;
      var end = ta.selectionEnd || 0;
      var value = ta.value;
      if (start === end && !outdent) {
        insertAtCursor('  ');
        return;
      }
      var lineStart = value.lastIndexOf('\n', start - 1) + 1;
      var block = value.slice(lineStart, end);
      var next = block.split('\n').map(function (l) {
        return outdent ? l.replace(/^( {1,2}|\t)/, '') : '  ' + l;
      }).join('\n');
      ta.value = value.slice(0, lineStart) + next + value.slice(end);
      ta.setSelectionRange(lineStart, lineStart + next.length);
      renderHighlight();
      syncEditorScroll();
      ta.focus();
    }

    function findNext(dir) {
      var q = findInput.value;
      if (q === '') { findInfo.textContent = ''; return; }
      var hay = ta.value.toLowerCase();
      var needle = q.toLowerCase();
      var from = dir > 0 ? (ta.selectionEnd || 0) : (ta.selectionStart || 0) - 1;
      var idx = dir > 0 ? hay.indexOf(needle, from) : hay.lastIndexOf(needle, from);
      if (idx === -1) {
        idx = dir > 0 ? hay.indexOf(needle, 0) : hay.lastIndexOf(needle);
        if (idx === -1) {
          findInfo.textContent = '找不到「' + q + '」';
          return;
        }
        findInfo.textContent = '已繞回' + (dir > 0 ? '開頭' : '結尾');
      } else {
        var total = hay.split(needle).length - 1;
        var before = hay.slice(0, idx).split(needle).length - 1;
        findInfo.textContent = '第 ' + (before + 1) + ' / ' + total + ' 處';
      }
      ta.focus();
      ta.setSelectionRange(idx, idx + q.length);
      /* 粗略捲動到該行 */
      var line = ta.value.slice(0, idx).split('\n').length - 1;
      ta.scrollTop = Math.max(0, line * S.fontSize * 1.55 - 40);
      syncEditorScroll();
      renderGutter();
      updateCursorStatus();
    }

    /* 自動完成 */
    var acEl = null;
    var acItems = [];
    var acIndex = 0;
    var acWordStart = 0;

    function completionCandidates(prefix) {
      var p = prefix.toLowerCase();
      var out = [];
      var seen = {};
      function add(text, kind, insert) {
        var key = text.toLowerCase();
        if (seen[key]) return;
        if (p && key.indexOf(p) !== 0) return;
        seen[key] = true;
        out.push({ text: text, kind: kind, insert: insert || text });
      }
      SQL_KEYWORDS.forEach(function (k) { add(k, '關鍵字'); });
      COLUMN_TYPES.forEach(function (t) { add(t, '型別'); });
      S.tables.forEach(function (t) {
        add(t.name, t.type === 'view' ? '檢視表' : '資料表', quoteIdent(t.name));
        t.columns.forEach(function (c) { add(c.name, t.name + ' 欄位'); });
      });
      functionNames().forEach(function (name) {
        add(name, '函數', name + '()');
      });
      return out.slice(0, 40);
    }

    function functionNames() {
      var deps = depsStatus();
      if (!deps.functions) return [];
      return normalizeFunctions(deps.functions.list).map(function (f) {
        return f.name;
      });
    }

    function showAutocomplete() {
      var pos = ta.selectionStart || 0;
      var before = ta.value.slice(0, pos);
      var m = before.match(/[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff]*$/);
      var prefix = m ? m[0] : '';
      acWordStart = pos - prefix.length;
      acItems = completionCandidates(prefix);
      if (acItems.length === 0) { hideAutocomplete(); return; }
      acIndex = 0;
      if (!acEl) {
        acEl = el('div', 'data-autocomplete');
        editorScroll.appendChild(acEl);
      }
      renderAutocomplete();
      /* 依游標行列粗略定位 */
      var lines = before.split('\n');
      var lineNo = lines.length - 1;
      var colNo = lines[lineNo].length;
      var charW = S.fontSize * 0.6;
      var x = 14 + colNo * charW - ta.scrollLeft;
      var y = 10 + (lineNo + 1) * S.fontSize * 1.55 - ta.scrollTop;
      acEl.style.left = Math.max(4, Math.min(x, editorScroll.clientWidth - 250)) + 'px';
      acEl.style.top = Math.max(4, Math.min(y, editorScroll.clientHeight - 80)) + 'px';
      acEl.style.display = '';
    }

    function renderAutocomplete() {
      if (!acEl) return;
      clear(acEl);
      acItems.forEach(function (item, idx) {
        var row = el('div', 'data-ac-item' + (idx === acIndex ? ' data-sel' : ''));
        row.appendChild(el('span', '', item.text));
        row.appendChild(el('span', 'data-ac-kind', item.kind));
        row.addEventListener('mousedown', function (ev) {
          ev.preventDefault();
          acIndex = idx;
          acceptAutocomplete();
        });
        acEl.appendChild(row);
      });
      var sel = acEl.childNodes[acIndex];
      if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
    }

    function hideAutocomplete() {
      if (acEl) acEl.style.display = 'none';
      acItems = [];
    }

    function acceptAutocomplete() {
      var item = acItems[acIndex];
      if (!item) { hideAutocomplete(); return; }
      var pos = ta.selectionStart || 0;
      ta.value = ta.value.slice(0, acWordStart) + item.insert + ta.value.slice(pos);
      var next = acWordStart + item.insert.length;
      if (item.insert.slice(-2) === '()') next -= 1;
      ta.setSelectionRange(next, next);
      hideAutocomplete();
      renderHighlight();
      syncEditorScroll();
      ta.focus();
    }

    ta.addEventListener('keydown', function (ev) {
      var mod = ev.ctrlKey || ev.metaKey;
      if (acItems.length > 0 && acEl && acEl.style.display !== 'none') {
        if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          acIndex = Math.min(acItems.length - 1, acIndex + 1);
          renderAutocomplete();
          return;
        }
        if (ev.key === 'ArrowUp') {
          ev.preventDefault();
          acIndex = Math.max(0, acIndex - 1);
          renderAutocomplete();
          return;
        }
        if (ev.key === 'Enter' || ev.key === 'Tab') {
          ev.preventDefault();
          acceptAutocomplete();
          return;
        }
        if (ev.key === 'Escape') {
          ev.preventDefault();
          hideAutocomplete();
          return;
        }
      }
      if (mod && ev.key === 'Enter') {
        ev.preventDefault();
        runEditor(ev.shiftKey);
      } else if (ev.key === 'F5') {
        ev.preventDefault();
        runEditor(false);
      } else if (mod && (ev.key === 's' || ev.key === 'S')) {
        ev.preventDefault();
        saveSqlDialog();
      } else if (mod && (ev.key === 'o' || ev.key === 'O')) {
        ev.preventDefault();
        openFileDialog();
      } else if (mod && (ev.key === 'f' || ev.key === 'F') && !ev.shiftKey) {
        ev.preventDefault();
        findBar.style.display = '';
        findInput.focus();
        findInput.select();
      } else if (mod && ev.shiftKey && (ev.key === 'f' || ev.key === 'F')) {
        ev.preventDefault();
        formatEditor();
      } else if (mod && (ev.key === 'e' || ev.key === 'E')) {
        ev.preventDefault();
        explainCurrent();
      } else if (mod && ev.key === '/') {
        ev.preventDefault();
        toggleComment();
      } else if (ev.ctrlKey && ev.key === ' ') {
        ev.preventDefault();
        showAutocomplete();
      } else if (mod && (ev.key === '=' || ev.key === '+')) {
        ev.preventDefault();
        setFontSize(S.fontSize + 1);
      } else if (mod && ev.key === '-') {
        ev.preventDefault();
        setFontSize(S.fontSize - 1);
      } else if (ev.key === 'Tab') {
        ev.preventDefault();
        indentSelection(ev.shiftKey);
      } else if (ev.key === 'Enter') {
        /* 自動縮排：沿用上一行縮排，括號後加一層 */
        var pos = ta.selectionStart || 0;
        var before = ta.value.slice(0, pos);
        var lastLine = before.slice(before.lastIndexOf('\n') + 1);
        var indent = (lastLine.match(/^\s*/) || [''])[0];
        if (/\(\s*$/.test(lastLine)) indent += '  ';
        if (indent) {
          ev.preventDefault();
          insertAtCursor('\n' + indent);
        }
      }
    });

    /* 編輯器高度拖曳 */
    splitH.addEventListener('pointerdown', function (ev) {
      ev.preventDefault();
      splitH.classList.add('data-dragging');
      var startY = ev.clientY;
      var startH = editorWrap.offsetHeight;
      var totalH = queryView.clientHeight || 1;
      function onMove(moveEv) {
        var next = startH + (moveEv.clientY - startY);
        var pct = Math.max(18, Math.min(78, next / totalH * 100));
        editorWrap.style.flex = '0 0 ' + pct + '%';
      }
      function onUp() {
        splitH.classList.remove('data-dragging');
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
      }
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
    });

    /* ---------- 資料庫生命週期 ---------- */
    function requireDb() {
      if (S.db) return true;
      var deps = depsStatus();
      if (!deps.hasCreate) {
        showBanner('err',
          'SQL 引擎模組（KOS.data.sql）尚未載入，無法建立資料庫。' +
          '請確認 data-sql 引擎檔案已在整合時載入後再試。',
          [{ label: '重新檢查', action: function () { initDatabase(); } }]);
        log('err', 'SQL 引擎模組尚未載入（KOS.data.sql.createDB 不存在）');
        return false;
      }
      return createFreshDb(S.dbName);
    }

    function createFreshDb(name) {
      var deps = depsStatus();
      if (!deps.hasCreate) return false;
      try {
        var db = null;
        try { db = deps.sql.createDB(name); } catch (e1) { db = null; }
        if (!db) db = deps.sql.createDB();
        if (!db || typeof db !== 'object') {
          throw new Error('createDB 沒有回傳資料庫物件');
        }
        S.db = db;
        S.dbName = name || '未命名資料庫';
        S.dbPath = '';
        S.erPositions = {};
        S.currentTable = '';
        log('ok', '已建立資料庫「' + S.dbName + '」');
        return true;
      } catch (err) {
        log('err', '建立資料庫失敗：' + err.message);
        showBanner('err', '建立資料庫失敗：' + err.message);
        return false;
      }
    }

    function adoptDb(db, name, path) {
      S.db = db;
      if (name) S.dbName = name;
      S.dbPath = path || '';
      S.erPositions = {};
      S.currentTable = '';
      S.dirty = false;
      refreshSchema(false);
      renderStatus();
    }

    function serializeDb() {
      if (!S.db) return null;
      if (typeof S.db.serialize === 'function') {
        var out = S.db.serialize();
        return typeof out === 'string' ? out : JSON.stringify(out, null, 2);
      }
      var deps = depsStatus();
      if (deps.sql && typeof deps.sql.serialize === 'function') {
        var out2 = deps.sql.serialize(S.db);
        return typeof out2 === 'string' ? out2 : JSON.stringify(out2, null, 2);
      }
      return null;
    }

    var persistTimer = null;
    function persistLastDbSoon() {
      clearTimeout(persistTimer);
      persistTimer = setTimeout(persistLastDb, 800);
    }

    function persistLastDb() {
      if (!S.db || S.destroyed) return;
      try {
        var text = serializeDb();
        if (text && text.length < 1500000) {
          storageSet('data-sql-lastdb', {
            name: S.dbName, path: S.dbPath, data: text, time: Date.now()
          });
        }
      } catch (e) { /* 序列化失敗就不持久化 */ }
    }

    function restoreLastDb() {
      var saved = storageGet('data-sql-lastdb', null);
      if (!saved || !saved.data) return false;
      var deps = depsStatus();
      if (!deps.sql || typeof deps.sql.deserialize !== 'function') return false;
      try {
        var db = null;
        try { db = deps.sql.deserialize(saved.data); } catch (e1) {
          db = deps.sql.deserialize(JSON.parse(saved.data));
        }
        if (!db) return false;
        adoptDb(db, saved.name || '未命名資料庫', saved.path || '');
        log('info', '已還原上次的資料庫「' + S.dbName + '」（' +
          relTime(saved.time) + '儲存）');
        return true;
      } catch (err) {
        log('warn', '還原上次資料庫失敗：' + err.message);
        return false;
      }
    }

    function newDatabase() {
      function doNew() {
        promptDialog('新建資料庫', '資料庫名稱', '未命名資料庫',
          '目前資料庫若未儲存到檔案，內容將被取代。', function (name) {
            if (createFreshDb(name)) {
              S.dirty = false;
              clearResults('新資料庫尚無查詢結果');
              refreshSchema(false);
              renderStatus();
              persistLastDb();
              notify('SQL 資料庫', '已建立「' + name + '」');
            }
          });
      }
      if (S.dirty && S.tables.length > 0) {
        confirmDialog('新建資料庫',
          '目前資料庫「' + S.dbName + '」有未儲存的變更，確定要捨棄並新建嗎？',
          '捨棄並新建', true, doNew);
      } else {
        doNew();
      }
    }

    function seedDemo() {
      if (!requireDb()) return;
      function doSeed() {
        try {
          var ret = null;
          if (typeof S.db.seedDemo === 'function') {
            ret = S.db.seedDemo();
          } else {
            var deps = depsStatus();
            if (deps.sql && typeof deps.sql.seedDemo === 'function') {
              ret = deps.sql.seedDemo(S.db);
            } else {
              throw new Error('引擎未提供 seedDemo');
            }
          }
          if (ret && typeof ret === 'object' && ret !== S.db &&
              (ret.query || ret.exec || ret.tables)) {
            S.db = ret;
          }
          S.dbName = '示範資料庫（示意資料）';
          markDirty(true);
          refreshSchema(false);
          log('ok', '已載入示範資料庫（示意資料，僅供練習查詢）');
          notify('SQL 資料庫', '示範資料庫已載入（示意資料）');
          var first = S.tables.filter(function (t) { return t.type === 'table'; })[0];
          if (first) previewTable(first.name);
        } catch (err) {
          log('err', '載入示範資料失敗：' + err.message);
          showBanner('err', '載入示範資料失敗：' + err.message);
        }
      }
      if (S.tables.length > 0) {
        confirmDialog('載入示範資料庫',
          '示範資料（示意資料）會寫入目前資料庫，可能與現有資料表同名衝突。確定繼續？',
          '載入示範資料', false, doSeed);
      } else {
        doSeed();
      }
    }

    /* ---------- 結構讀取 ---------- */
    function callDb(method, arg) {
      if (!S.db || typeof S.db[method] !== 'function') return undefined;
      return arg === undefined ? S.db[method]() : S.db[method](arg);
    }

    function fetchColumns(tableName, known) {
      if (known && known.length > 0) return known;
      var raw = undefined;
      try { raw = callDb('schema', tableName); } catch (e) { raw = undefined; }
      var cols = columnsFromSchema(raw, tableName);
      if (cols.length > 0) return cols;
      /* 退而求其次：查一列看欄位名 */
      try {
        var res = execStatement('SELECT * FROM ' + quoteIdent(tableName) + ' LIMIT 1',
          [], true);
        if (res && res.columns.length > 0) {
          return res.columns.map(function (c) {
            return { name: c.name, type: c.type || '', pk: false, fk: null,
              notNull: false, unique: false, def: null };
          });
        }
      } catch (e2) { /* 忽略 */ }
      return [];
    }

    function columnsFromSchema(raw, tableName) {
      if (!raw) return [];
      if (isArr(raw)) {
        if (raw.length > 0 && isObj(raw[0]) &&
            (raw[0].columns || raw[0].name === tableName)) {
          var match = raw.filter(function (t) {
            return str(t.name).toLowerCase() === str(tableName).toLowerCase();
          })[0];
          if (match) return normalizeColumns(match.columns || []);
          if (raw[0].columns) return [];
        }
        return normalizeColumns(raw);
      }
      if (isObj(raw)) {
        if (isArr(raw.columns)) return normalizeColumns(raw.columns);
        var byName = raw[tableName];
        if (byName) {
          return normalizeColumns(isArr(byName) ? byName : byName.columns || []);
        }
        var keys = Object.keys(raw);
        for (var i = 0; i < keys.length; i++) {
          if (keys[i].toLowerCase() === str(tableName).toLowerCase()) {
            var v = raw[keys[i]];
            return normalizeColumns(isArr(v) ? v : v.columns || []);
          }
        }
      }
      return [];
    }

    function refreshSchema(announce) {
      if (!S.db) {
        S.tables = [];
        S.indexes = [];
        S.stats = normalizeStats(null, [], []);
        renderTree();
        renderStatus();
        return;
      }
      var tables = [];
      var indexes = [];
      try {
        tables = normalizeTables(callDb('tables'));
      } catch (err) {
        log('err', '讀取資料表清單失敗：' + err.message);
      }
      /* tables() 可能只回資料表，檢視表另從 schema() 補 */
      try {
        var schemaAll = callDb('schema');
        var fromSchema = normalizeTables(
          isArr(schemaAll) ? schemaAll : isObj(schemaAll) ? schemaAll.tables : null);
        fromSchema.forEach(function (t) {
          var exists = tables.some(function (x) {
            return x.name.toLowerCase() === t.name.toLowerCase();
          });
          if (!exists) tables.push(t);
          else if (t.columns.length > 0) {
            tables.forEach(function (x) {
              if (x.name.toLowerCase() === t.name.toLowerCase() &&
                  x.columns.length === 0) x.columns = t.columns;
            });
          }
        });
      } catch (e) { /* schema() 不支援無參數時忽略 */ }
      try {
        indexes = normalizeIndexes(callDb('indexes'));
      } catch (e2) { indexes = []; }
      /* 補欄位（ER 圖與範本需要）；只補缺的，避免太慢 */
      tables.forEach(function (t) {
        if (t.columns.length === 0) {
          try { t.columns = fetchColumns(t.name, []); } catch (e3) { t.columns = []; }
        }
        if (t.rowCount === null && t.type === 'table') {
          try {
            var r = execStatement(
              'SELECT COUNT(*) AS n FROM ' + quoteIdent(t.name), [], true);
            if (r && r.rows.length > 0) t.rowCount = Number(r.rows[0][0]);
          } catch (e4) { /* 忽略 */ }
        }
      });
      tables.sort(function (a, b) { return a.name.localeCompare(b.name); });
      indexes.sort(function (a, b) { return a.name.localeCompare(b.name); });
      S.tables = tables;
      S.indexes = indexes;
      var rawStats = null;
      try { rawStats = callDb('stats'); } catch (e5) { rawStats = null; }
      S.stats = normalizeStats(rawStats, tables, indexes);
      renderTree();
      renderStatus();
      if (S.view === 'er') renderER();
      if (announce) {
        log('info', '結構已重新整理：' + S.stats.tables + ' 張資料表、' +
          S.stats.views + ' 個檢視表、' + S.stats.indexes + ' 個索引');
      }
    }

    function findTable(name) {
      var lower = str(name).toLowerCase();
      for (var i = 0; i < S.tables.length; i++) {
        if (S.tables[i].name.toLowerCase() === lower) return S.tables[i];
      }
      return null;
    }

    /* ---------- 結構樹 ---------- */
    function badge(text, cls, title) {
      var b = el('span', 'data-badge' + (cls ? ' ' + cls : ''), text);
      if (title) b.title = title;
      return b;
    }

    function renderTree() {
      clear(treeHost);
      var filter = trim(treeFilter.value).toLowerCase();
      function matches(t) {
        if (!filter) return true;
        if (t.name.toLowerCase().indexOf(filter) !== -1) return true;
        return t.columns.some(function (c) {
          return c.name.toLowerCase().indexOf(filter) !== -1;
        });
      }
      var groups = [
        { type: 'table', label: '資料表', icon: '🗄️' },
        { type: 'view', label: '檢視表', icon: '👁️' }
      ];
      var anyShown = false;
      groups.forEach(function (group) {
        var items = S.tables.filter(function (t) {
          return t.type === group.type && matches(t);
        });
        var total = S.tables.filter(function (t) { return t.type === group.type; }).length;
        var groupEl = el('div', 'data-tree-group');
        var head = el('div', 'data-tree-group-head',
          group.icon + ' ' + group.label + '（' + total + '）');
        groupEl.appendChild(head);
        if (items.length === 0) {
          var empty = el('div', 'data-hint',
            total === 0 ? '（尚無）' : '（無符合篩選）');
          empty.style.padding = '2px 14px 6px';
          groupEl.appendChild(empty);
        }
        items.forEach(function (t) {
          anyShown = true;
          groupEl.appendChild(treeItem(t, group.icon));
        });
        treeHost.appendChild(groupEl);
      });
      /* 索引 */
      var ixGroup = el('div', 'data-tree-group');
      ixGroup.appendChild(el('div', 'data-tree-group-head',
        '⚡ 索引（' + S.indexes.length + '）'));
      var shownIx = S.indexes.filter(function (ix) {
        return !filter || ix.name.toLowerCase().indexOf(filter) !== -1 ||
          ix.table.toLowerCase().indexOf(filter) !== -1;
      });
      if (shownIx.length === 0) {
        var ixEmpty = el('div', 'data-hint',
          S.indexes.length === 0 ? '（尚無）' : '（無符合篩選）');
        ixEmpty.style.padding = '2px 14px 6px';
        ixGroup.appendChild(ixEmpty);
      }
      shownIx.forEach(function (ix) {
        var row = el('div', 'data-tree-item');
        row.appendChild(el('span', 'data-tree-toggle', ''));
        row.appendChild(el('span', '', '⚡'));
        var name = el('span', 'data-tree-name', ix.name);
        name.title = ix.name + (ix.table ? ' ON ' + ix.table +
          ' (' + ix.columns.join(', ') + ')' : '');
        row.appendChild(name);
        if (ix.unique) row.appendChild(badge('UQ', 'data-badge-uq', '唯一索引'));
        row.appendChild(el('span', 'data-tree-meta', ix.table));
        row.addEventListener('click', function () {
          log('info', '索引 ' + ix.name + (ix.table
            ? '：ON ' + ix.table + ' (' + ix.columns.join(', ') + ')' +
              (ix.unique ? ' UNIQUE' : '')
            : ''));
          if (ix.table && findTable(ix.table)) previewTable(ix.table);
        });
        row.addEventListener('contextmenu', function (ev) {
          ev.preventDefault();
          showMenu(ev.clientX, ev.clientY, [
            { label: '刪除索引 ' + ix.name, icon: '🗑️', danger: true,
              action: function () {
                confirmDialog('刪除索引',
                  '確定要刪除索引「' + ix.name + '」嗎？（不影響資料）',
                  '刪除索引', true, function () {
                    runStatements(['DROP INDEX ' + quoteIdent(ix.name) + ';'],
                      { source: 'drop-index' });
                  });
              } }
          ]);
        });
        ixGroup.appendChild(row);
      });
      treeHost.appendChild(ixGroup);
      if (!anyShown && S.tables.length === 0) {
        var hint = el('div', 'data-empty');
        hint.appendChild(el('span', 'data-empty-icon', '🗄️'));
        hint.appendChild(el('div', '', '這個資料庫還沒有資料表。'));
        hint.appendChild(el('div', 'data-hint',
          '可以按上方「🧪 示範資料庫」載入示意資料，\n或「➕ 資料表」用精靈建立。'));
        hint.style.whiteSpace = 'pre-wrap';
        treeHost.appendChild(hint);
      }
    }

    function treeItem(t, icon) {
      var wrap = el('div');
      var expanded = !!S.expanded[t.name] || trim(treeFilter.value) !== '';
      var row = el('div', 'data-tree-item' +
        (S.selectedTable === t.name ? ' data-sel' : ''));
      var toggle = el('span', 'data-tree-toggle' + (expanded ? ' data-open' : ''), '▶');
      toggle.title = expanded ? '收合欄位' : '展開欄位';
      toggle.addEventListener('click', function (ev) {
        ev.stopPropagation();
        S.expanded[t.name] = !S.expanded[t.name];
        renderTree();
      });
      row.appendChild(toggle);
      row.appendChild(el('span', '', icon));
      var name = el('span', 'data-tree-name', t.name);
      name.title = t.name + '（點擊預覽資料）';
      row.appendChild(name);
      if (t.rowCount !== null && t.rowCount !== undefined) {
        row.appendChild(el('span', 'data-tree-meta', fmtInt(t.rowCount) + ' 列'));
      }
      var actions = el('span', 'data-tree-actions');
      actions.appendChild(btn('▶', 'data-btn-sm', '預覽前 100 列', function (ev) {
        ev.stopPropagation();
        previewTable(t.name);
      }));
      actions.appendChild(btn('⋯', 'data-btn-sm', '更多操作', function (ev) {
        ev.stopPropagation();
        tableMenu(ev.clientX, ev.clientY, t);
      }));
      row.appendChild(actions);
      row.addEventListener('click', function () {
        S.selectedTable = t.name;
        renderTree();
        previewTable(t.name);
      });
      row.addEventListener('dblclick', function () {
        S.expanded[t.name] = !S.expanded[t.name];
        renderTree();
      });
      row.addEventListener('contextmenu', function (ev) {
        ev.preventDefault();
        S.selectedTable = t.name;
        tableMenu(ev.clientX, ev.clientY, t);
      });
      wrap.appendChild(row);
      if (expanded) {
        var cols = el('div', 'data-tree-cols');
        if (t.columns.length === 0) {
          cols.appendChild(el('div', 'data-hint', '（無法取得欄位資訊）'));
        }
        t.columns.forEach(function (c) {
          var crow = el('div', 'data-tree-col');
          crow.title = '點擊把欄位名插入編輯器';
          crow.appendChild(el('span', 'data-col-name', c.name));
          if (c.pk) crow.appendChild(badge('PK', 'data-badge-pk', '主鍵'));
          if (c.fk) {
            crow.appendChild(badge('FK', 'data-badge-fk',
              '外鍵 → ' + c.fk.table + (c.fk.column ? '.' + c.fk.column : '')));
          }
          if (c.notNull && !c.pk) crow.appendChild(badge('NN', 'data-badge-nn', 'NOT NULL'));
          if (c.unique && !c.pk) crow.appendChild(badge('UQ', 'data-badge-uq', 'UNIQUE'));
          crow.appendChild(el('span', 'data-col-type', c.type || ''));
          crow.addEventListener('click', function () {
            insertAtCursor(quoteIdent(c.name));
          });
          crow.addEventListener('contextmenu', function (ev) {
            ev.preventDefault();
            columnMenu(ev.clientX, ev.clientY, t, c);
          });
          cols.appendChild(crow);
        });
        wrap.appendChild(cols);
      }
      return wrap;
    }

    function tableMenu(x, y, t) {
      var isView = t.type === 'view';
      showMenu(x, y, [
        { head: (isView ? '檢視表 ' : '資料表 ') + t.name },
        { label: '預覽資料（前 100 列）', icon: '▶', action: function () {
          previewTable(t.name);
        } },
        { label: '顯示結構定義', icon: '🏗️', action: function () {
          showTableDdl(t);
        } },
        { sep: true },
        { label: '產生 SELECT 範本', icon: '🔎', action: function () {
          setEditorText(templateSelect(t.name, t.columns), true);
          setView('query');
        } },
        { label: '產生 INSERT 範本', icon: '➕', action: function () {
          setEditorText(templateInsert(t.name, t.columns), true);
          setView('query');
        }, },
        { label: '產生 UPDATE 範本', icon: '✏️', action: function () {
          setEditorText(templateUpdate(t.name, t.columns), true);
          setView('query');
        } },
        { label: '產生 DELETE 範本', icon: '➖', action: function () {
          setEditorText(templateDelete(t.name, t.columns), true);
          setView('query');
        } },
        { label: '新增一列（表單）…', icon: '📝', action: function () {
          insertRowDialog(t);
        } },
        { sep: true },
        { label: '匯出整表 CSV', icon: '⬇️', action: function () {
          exportTable(t, 'csv');
        } },
        { label: '匯出整表 JSON', icon: '⬇️', action: function () {
          exportTable(t, 'json');
        } },
        { label: '複製資料表名稱', icon: '📋', action: function () {
          copyText(t.name, function () { log('info', '已複製：' + t.name); });
        } },
        { sep: true },
        { label: '建立索引…', icon: '⚡', action: function () {
          createIndexDialog(t);
        } },
        { label: '重新命名…', icon: '🏷️', action: function () {
          renameTableDialog(t);
        } },
        { label: '清空資料（DELETE）…', icon: '🧹', danger: true, action: function () {
          confirmDialog('清空資料表',
            '確定要刪除「' + t.name + '」的全部資料列嗎？資料表結構會保留。',
            '清空', true, function () {
              runStatements(['DELETE FROM ' + quoteIdent(t.name) + ';'],
                { source: 'truncate', previewAfter: t.name });
            });
        } },
        { label: isView ? '刪除檢視表…' : '刪除資料表…', icon: '🗑️',
          danger: true, action: function () {
            confirmDialog(isView ? '刪除檢視表' : '刪除資料表',
              '確定要 DROP ' + (isView ? 'VIEW' : 'TABLE') + '「' + t.name +
              '」嗎？此操作無法復原。',
              '刪除', true, function () {
                runStatements(['DROP ' + (isView ? 'VIEW' : 'TABLE') + ' ' +
                  quoteIdent(t.name) + ';'], { source: 'drop' });
              });
          } }
      ]);
    }

    function columnMenu(x, y, t, c) {
      showMenu(x, y, [
        { head: t.name + '.' + c.name + (c.type ? '（' + c.type + '）' : '') },
        { label: '插入欄位名到編輯器', icon: '✏️', action: function () {
          insertAtCursor(quoteIdent(c.name));
        } },
        { label: '查詢此欄位分佈', icon: '📊', action: function () {
          var sql = 'SELECT ' + quoteIdent(c.name) + ', COUNT(*) AS n\nFROM ' +
            quoteIdent(t.name) + '\nGROUP BY ' + quoteIdent(c.name) +
            '\nORDER BY n DESC\nLIMIT 50;';
          setEditorText(sql, false);
          setView('query');
          runStatements([sql], { source: 'column-dist' });
        } },
        { label: '查詢空值數量', icon: '∅', action: function () {
          var sql = 'SELECT COUNT(*) AS 空值數 FROM ' + quoteIdent(t.name) +
            ' WHERE ' + quoteIdent(c.name) + ' IS NULL;';
          setEditorText(sql, false);
          setView('query');
          runStatements([sql], { source: 'column-nulls' });
        } },
        { label: '在此欄位建立索引', icon: '⚡', action: function () {
          var idxName = 'idx_' + t.name + '_' + c.name;
          runStatements(['CREATE INDEX ' + quoteIdent(idxName) + ' ON ' +
            quoteIdent(t.name) + ' (' + quoteIdent(c.name) + ');'],
            { source: 'create-index' });
        } }
      ]);
    }

    function showTableDdl(t) {
      var ddl = t.sql;
      if (!ddl && t.columns.length > 0) {
        ddl = t.type === 'view'
          ? '-- 檢視表定義未由引擎提供'
          : buildCreateTableDDL(t.name, t.columns, false) +
            '\n-- （依欄位資訊重建，僅供參考）';
      }
      if (!ddl) ddl = '-- 無法取得「' + t.name + '」的結構定義';
      openModal('🏗️ 結構定義 — ' + t.name, function (api) {
        api.body.appendChild(el('pre', 'data-code', ddl));
        if (t.columns.length > 0) {
          var grid = el('div', 'data-grid-wrap');
          grid.style.maxHeight = '260px';
          grid.style.border = '1px solid var(--border)';
          grid.style.borderRadius = '8px';
          var table = el('table', 'data-table');
          var thead = el('thead');
          var hrow = el('tr');
          ['欄位', '型別', '主鍵', '外鍵', 'NOT NULL', 'UNIQUE', '預設值']
            .forEach(function (h) { hrow.appendChild(el('th', '', h)); });
          thead.appendChild(hrow);
          table.appendChild(thead);
          var tbody = el('tbody');
          t.columns.forEach(function (c) {
            var row = el('tr');
            row.appendChild(el('td', '', c.name));
            row.appendChild(el('td', '', c.type || '—'));
            row.appendChild(el('td', '', c.pk ? '✔' : ''));
            row.appendChild(el('td', '', c.fk
              ? c.fk.table + (c.fk.column ? '.' + c.fk.column : '') : ''));
            row.appendChild(el('td', '', c.notNull ? '✔' : ''));
            row.appendChild(el('td', '', c.unique ? '✔' : ''));
            row.appendChild(el('td', '', c.def === null || c.def === undefined
              ? '' : displayValue(c.def)));
            tbody.appendChild(row);
          });
          table.appendChild(tbody);
          grid.appendChild(table);
          api.body.appendChild(grid);
        }
        api.addButton('複製 DDL', '', function () {
          copyText(ddl, function (ok) {
            log(ok ? 'ok' : 'warn', ok ? '已複製 DDL' : '複製失敗');
          });
        });
        api.addButton('放入編輯器', '', function (close) {
          close();
          setEditorText(ddl, true);
          setView('query');
        });
        api.addButton('關閉', 'data-btn-primary', function (close) { close(); });
      }, { wide: true });
    }

    function renameTableDialog(t) {
      promptDialog('重新命名' + (t.type === 'view' ? '檢視表' : '資料表'),
        '新名稱', t.name, '將執行 ALTER TABLE … RENAME TO …', function (name) {
          if (name === t.name) return;
          if (!isValidIdent(name)) {
            log('err', '名稱不合法：「' + name + '」');
            showBanner('err', '名稱不合法，請用英文字母、數字、底線或中文開頭。');
            return;
          }
          runStatements(['ALTER TABLE ' + quoteIdent(t.name) + ' RENAME TO ' +
            quoteIdent(name) + ';'], { source: 'rename', previewAfter: name });
        });
    }

    function createIndexDialog(t) {
      openModal('⚡ 建立索引 — ' + t.name, function (api) {
        var nameField = el('div', 'data-field');
        nameField.appendChild(el('label', '', '索引名稱'));
        var nameInput = el('input', 'data-input');
        nameInput.value = 'idx_' + t.name + '_';
        nameField.appendChild(nameInput);
        api.body.appendChild(nameField);
        api.body.appendChild(el('p', 'data-hint', '勾選要納入索引的欄位（可多選）：'));
        var checks = [];
        t.columns.forEach(function (c) {
          var label = el('label', 'data-check');
          label.style.display = 'flex';
          label.style.padding = '3px 0';
          var box = el('input');
          box.type = 'checkbox';
          label.appendChild(box);
          label.appendChild(el('span', '', c.name + (c.type ? '（' + c.type + '）' : '')));
          api.body.appendChild(label);
          checks.push({ col: c.name, box: box });
          box.addEventListener('change', function () {
            var chosen = checks.filter(function (x) { return x.box.checked; })
              .map(function (x) { return x.col; });
            nameInput.value = 'idx_' + t.name +
              (chosen.length ? '_' + chosen.join('_') : '_');
          });
        });
        var uniqueLabel = el('label', 'data-check');
        var uniqueBox = el('input');
        uniqueBox.type = 'checkbox';
        uniqueLabel.appendChild(uniqueBox);
        uniqueLabel.appendChild(el('span', '', '唯一索引（UNIQUE）'));
        api.body.appendChild(uniqueLabel);
        api.addButton('取消', '', function (close) { close(); });
        api.addButton('建立索引', 'data-btn-primary', function (close) {
          var chosen = checks.filter(function (x) { return x.box.checked; })
            .map(function (x) { return x.col; });
          if (chosen.length === 0) {
            log('warn', '請至少勾選一個欄位');
            return;
          }
          if (!isValidIdent(nameInput.value.trim())) {
            log('err', '索引名稱不合法');
            return;
          }
          close();
          runStatements(['CREATE ' + (uniqueBox.checked ? 'UNIQUE ' : '') +
            'INDEX ' + quoteIdent(nameInput.value.trim()) + ' ON ' +
            quoteIdent(t.name) + ' (' + chosen.map(quoteIdent).join(', ') + ');'],
            { source: 'create-index' });
        });
      });
    }

    /* ---------- 查詢執行 ---------- */
    function execStatement(sql, params, silent) {
      if (!S.db) throw new Error('資料庫尚未建立');
      params = params || [];
      var readOnly = isReadOnly(sql);
      var raw;
      if (readOnly && typeof S.db.query === 'function') {
        raw = params.length ? S.db.query(sql, params) : S.db.query(sql);
      } else if (!readOnly && typeof S.db.exec === 'function') {
        raw = params.length ? S.db.exec(sql, params) : S.db.exec(sql);
      } else if (typeof S.db.query === 'function') {
        raw = params.length ? S.db.query(sql, params) : S.db.query(sql);
      } else if (typeof S.db.exec === 'function') {
        raw = params.length ? S.db.exec(sql, params) : S.db.exec(sql);
      } else {
        var deps = depsStatus();
        if (deps.sql && typeof deps.sql.query === 'function') {
          raw = deps.sql.query(S.db, sql, params);
        } else {
          throw new Error('引擎未提供 query / exec 方法');
        }
      }
      if (raw && typeof raw.then === 'function') {
        throw new Error('引擎回傳 Promise，本介面僅支援同步執行');
      }
      return normalizeResult(raw);
    }

    function runEditor(all) {
      var sql = all ? ta.value : (selectedText() || ta.value);
      if (trim(sql) === '') {
        log('warn', '編輯器是空的，請先輸入 SQL');
        ta.focus();
        return;
      }
      var stmts = splitStatements(sql);
      if (stmts.length === 0) {
        log('warn', '找不到可執行的語句（只有註解？）');
        return;
      }
      runStatements(stmts, { source: 'editor', historySql: sql });
    }

    function runStatements(stmts, opts) {
      opts = opts || {};
      if (!requireDb()) return;
      var params = [];
      if (opts.params) {
        params = opts.params;
      } else if (opts.source === 'editor') {
        try {
          params = parseParams(paramsInput.value);
        } catch (err) {
          log('err', '參數解析失敗：' + err.message);
          showBanner('err', '參數解析失敗：' + err.message);
          return;
        }
        var needed = stmts.reduce(function (sum, s) {
          return sum + countPlaceholders(s);
        }, 0);
        if (needed > 0 && params.length !== needed) {
          log('warn', '查詢需要 ' + needed + ' 個參數（?），' +
            '目前提供 ' + params.length + ' 個，仍嘗試執行');
        }
      }
      var resultSets = [];
      var totalMs = 0;
      var totalRows = 0;
      var anyWrite = false;
      var anyDDL = false;
      var failed = null;
      var paramOffset = 0;
      for (var i = 0; i < stmts.length; i++) {
        var stmt = stmts[i];
        var stmtParams = [];
        var ph = countPlaceholders(stmt);
        if (ph > 0 && params.length > 0) {
          stmtParams = params.slice(paramOffset, paramOffset + ph);
          paramOffset += ph;
        }
        var t0 = performance.now();
        try {
          var res = execStatement(stmt, stmtParams);
          var ms = performance.now() - t0;
          totalMs += ms;
          res.sql = stmt;
          res.ms = ms;
          res.index = i;
          resultSets.push(res);
          totalRows += res.rows.length;
          if (!isReadOnly(stmt)) anyWrite = true;
          if (isDDL(stmt)) anyDDL = true;
          log('sql', '▶ ' + oneLine(stmt));
          if (res.columns.length > 0) {
            log('ok', '✓ 回傳 ' + fmtInt(res.rows.length) + ' 列 × ' +
              res.columns.length + ' 欄（' + fmtMs(ms) + '）');
          } else if (res.affected !== null) {
            log('ok', '✓ 影響 ' + fmtInt(res.affected) + ' 列（' + fmtMs(ms) + '）');
          } else {
            log('ok', '✓ 執行完成（' + fmtMs(ms) + '）');
          }
          if (res.message) log('info', res.message);
        } catch (err) {
          var msErr = performance.now() - t0;
          totalMs += msErr;
          failed = err;
          log('sql', '▶ ' + oneLine(stmt));
          log('err', '✗ 第 ' + (i + 1) + ' 句失敗：' + err.message);
          if (stmts.length > 1 && i < stmts.length - 1) {
            log('warn', '後續 ' + (stmts.length - 1 - i) + ' 句已停止執行');
          }
          break;
        }
      }
      S.lastMs = totalMs;
      S.lastSql = stmts.join('\n');
      if (opts.historySql || opts.source === 'editor') {
        S.history = pushHistory(S.history, {
          sql: opts.historySql || stmts.join('\n'),
          ok: !failed,
          ms: Math.round(totalMs * 10) / 10,
          rows: totalRows
        });
        storageSet('data-sql-history', S.history);
        if (S.rightPanel === 'history') renderHistory();
      }
      if (anyWrite || anyDDL) {
        markDirty(true);
        refreshSchema(false);
      }
      if (resultSets.length > 0) {
        S.resultSets = resultSets;
        /* 顯示最後一個有欄位的結果，否則最後一個 */
        var showIdx = resultSets.length - 1;
        for (var k = resultSets.length - 1; k >= 0; k--) {
          if (resultSets[k].columns.length > 0) { showIdx = k; break; }
        }
        showResultSet(showIdx, opts);
      }
      if (failed) {
        setBottomTab('console');
        showBanner('err', '查詢失敗：' + failed.message);
      } else {
        clear(bannerHost);
        if (resultSets.some(function (r) { return r.columns.length > 0; })) {
          setBottomTab('result');
        }
      }
      if (opts.previewAfter && !failed) {
        var t = findTable(opts.previewAfter);
        if (t) previewTable(t.name, true);
      }
      renderStatus();
      return { ok: !failed, resultSets: resultSets, ms: totalMs };
    }

    function oneLine(sql) {
      var s = stripComments(sql).replace(/\s+/g, ' ').trim();
      return s.length > 160 ? s.slice(0, 157) + '…' : s;
    }

    function previewTable(name, keepEditor) {
      if (!requireDb()) return;
      S.selectedTable = name;
      var t = findTable(name);
      var sql = 'SELECT * FROM ' + quoteIdent(name) + ' LIMIT 100;';
      if (!keepEditor) setEditorText(sql, false);
      setView('query');
      var outcome = runStatements([sql], { source: 'preview' });
      if (outcome && outcome.ok) {
        S.currentTable = name;
        S.currentColumns = t ? t.columns : [];
        S.expanded[name] = true;
        renderResultBar();
        renderGrid();
        renderTree();
      }
    }

    function explainCurrent() {
      if (!requireDb()) return;
      var sql = selectedText() || ta.value;
      var stmts = splitStatements(sql);
      if (stmts.length === 0) {
        log('warn', '請先輸入要分析的查詢');
        return;
      }
      var target = stmts[0].replace(/;\s*$/, '');
      if (/^\s*explain\b/i.test(target)) {
        target = target.replace(/^\s*explain\s+(query\s+plan\s+)?/i, '');
      }
      var t0 = performance.now();
      try {
        var plan = null;
        if (typeof S.db.explain === 'function') {
          plan = S.db.explain(target);
        } else {
          var res = execStatement('EXPLAIN ' + target, []);
          if (res.rows.length > 0) {
            plan = res.rows.map(function (r) {
              return r.map(displayValue).join('  ');
            }).join('\n');
          }
        }
        S.plan = normalizePlan(plan);
        S.lastMs = performance.now() - t0;
        renderPlan();
        setBottomTab('plan');
        log('ok', '✓ 已產生執行計畫（' + fmtMs(S.lastMs) + '）：' + oneLine(target));
        renderStatus();
      } catch (err) {
        log('err', 'EXPLAIN 失敗：' + err.message);
        setBottomTab('console');
      }
    }

    function renderPlan() {
      clear(planHost);
      if (!S.plan) {
        var empty = el('div', 'data-empty');
        empty.appendChild(el('span', 'data-empty-icon', '🌳'));
        empty.appendChild(el('div', '',
          '尚無執行計畫。在編輯器寫好 SELECT 後按「🔍 計畫」或 Ctrl+E。'));
        planHost.appendChild(empty);
        return;
      }
      planHost.appendChild(planNodeEl(S.plan, true));
      var text = el('pre', 'data-code', planToText(S.plan, '', true, true));
      text.style.marginTop = '16px';
      planHost.appendChild(text);
    }

    function planNodeEl(node, isRoot) {
      var wrap = el('div', 'data-plan-node' + (isRoot ? ' data-plan-root' : ''));
      var card = el('div', 'data-plan-card');
      card.appendChild(el('span', 'data-plan-op', node.op));
      if (node.detail) card.appendChild(el('span', 'data-plan-detail', node.detail));
      if (node.cost !== null && node.cost !== undefined) {
        card.appendChild(el('span', 'data-plan-cost', 'cost ' + node.cost));
      }
      if (node.rows !== null && node.rows !== undefined) {
        card.appendChild(el('span', 'data-plan-cost', 'rows ≈ ' + fmtInt(node.rows)));
      }
      wrap.appendChild(card);
      (node.children || []).forEach(function (child) {
        wrap.appendChild(planNodeEl(child, false));
      });
      return wrap;
    }

    /* ---------- 結果表格 ---------- */
    function clearResults(message) {
      S.result = null;
      S.resultSets = [];
      S.currentTable = '';
      clear(gridWrap);
      var empty = el('div', 'data-empty');
      empty.appendChild(el('span', 'data-empty-icon', '📋'));
      empty.appendChild(el('div', '', message || '尚無查詢結果'));
      gridWrap.appendChild(empty);
      renderResultBar();
      resultCountBadge.style.display = 'none';
    }

    function showResultSet(idx, opts) {
      opts = opts || {};
      S.resultIndex = idx;
      S.result = S.resultSets[idx] || null;
      S.sortCol = -1;
      S.sortDir = '';
      S.page = 0;
      S.selCell = null;
      if (opts.source !== 'preview') {
        /* 一般查詢不綁定單一資料表，儲存格編輯需主鍵對應 */
        if (opts.source === 'editor') {
          S.currentTable = detectSingleTable(S.result ? S.result.sql : '');
          var t = S.currentTable ? findTable(S.currentTable) : null;
          S.currentColumns = t ? t.columns : [];
        }
      }
      renderResultBar();
      renderGrid();
      if (S.result) {
        resultCountBadge.textContent = fmtInt(S.result.rows.length) + ' 列';
        resultCountBadge.style.display = '';
      }
    }

    function detectSingleTable(sql) {
      if (!sql || firstKeyword(sql) !== 'SELECT') return '';
      if (/\bjoin\b/i.test(sql)) return '';
      var m = stripComments(sql).match(
        /\bfrom\s+(?:"([^"]+)"|\[([^\]]+)\]|`([^`]+)`|([A-Za-z_\u4e00-\u9fff][\w\u4e00-\u9fff]*))/i);
      if (!m) return '';
      var name = m[1] || m[2] || m[3] || m[4];
      var t = findTable(name);
      return t ? t.name : '';
    }

    function sortedResultRows() {
      if (!S.result) return [];
      if (S.sortCol < 0 || !S.sortDir) return S.result.rows;
      return sortRows(S.result.rows, S.sortCol, S.sortDir);
    }

    function renderResultBar() {
      clear(resultBar);
      var res = S.result;
      if (!res) {
        resultBar.appendChild(el('span', '', '執行查詢後，結果會顯示在這裡'));
        return;
      }
      if (S.resultSets.length > 1) {
        S.resultSets.forEach(function (rs, idx) {
          var chip = el('button', 'data-chip' +
            (idx === S.resultIndex ? ' data-on' : ''),
            '#' + (idx + 1) + ' ' + firstKeyword(rs.sql) +
            (rs.columns.length ? ' · ' + fmtInt(rs.rows.length) + ' 列' : ''));
          chip.type = 'button';
          chip.title = oneLine(rs.sql);
          chip.addEventListener('click', function () { showResultSet(idx); });
          resultBar.appendChild(chip);
        });
        resultBar.appendChild(el('span', 'data-sep'));
      }
      var info = '';
      if (res.columns.length > 0) {
        info = fmtInt(res.rows.length) + ' 列 × ' + res.columns.length + ' 欄';
      } else if (res.affected !== null) {
        info = '影響 ' + fmtInt(res.affected) + ' 列';
      } else {
        info = '執行完成（無結果集）';
      }
      if (res.ms !== undefined) info += ' · ' + fmtMs(res.ms);
      if (S.currentTable) info += ' · 資料表 ' + S.currentTable;
      resultBar.appendChild(el('span', '', info));
      if (res.message) {
        resultBar.appendChild(badge(res.message, 'data-badge-ok'));
      }
      resultBar.appendChild(el('span', 'data-spacer'));
      var hasRows = res.columns.length > 0;
      var csvBtn = btn('⬇️ CSV', 'data-btn-sm', '匯出目前結果為 CSV', function (ev) {
        exportMenu(ev, 'csv');
      });
      var jsonBtn = btn('⬇️ JSON', 'data-btn-sm', '匯出目前結果為 JSON', function (ev) {
        exportMenu(ev, 'json');
      });
      var copyBtn = btn('📋 複製', 'data-btn-sm', '複製結果（TSV，可貼到試算表）',
        function () {
          copyText(toTSV(res.columns, sortedResultRows()), function (ok) {
            log(ok ? 'ok' : 'warn', ok ? '已複製結果到剪貼簿' : '複製失敗');
          });
        });
      csvBtn.disabled = !hasRows;
      jsonBtn.disabled = !hasRows;
      copyBtn.disabled = !hasRows;
      resultBar.appendChild(csvBtn);
      resultBar.appendChild(jsonBtn);
      resultBar.appendChild(copyBtn);
      /* 分頁 */
      var rows = sortedResultRows();
      var pageCount = Math.max(1, Math.ceil(rows.length / S.pageSize));
      if (S.page >= pageCount) S.page = pageCount - 1;
      var pager = el('span', 'data-pager');
      var sizeSelect = el('select', 'data-select');
      [25, 50, 100, 250, 1000].forEach(function (size) {
        var opt = el('option', '', size + ' 列/頁');
        opt.value = String(size);
        if (size === S.pageSize) opt.selected = true;
        sizeSelect.appendChild(opt);
      });
      sizeSelect.addEventListener('change', function () {
        S.pageSize = Number(sizeSelect.value) || 100;
        S.page = 0;
        renderResultBar();
        renderGrid();
      });
      pager.appendChild(sizeSelect);
      var prev = btn('‹', 'data-btn-sm', '上一頁', function () {
        if (S.page > 0) { S.page--; renderResultBar(); renderGrid(); }
      });
      var next = btn('›', 'data-btn-sm', '下一頁', function () {
        if (S.page < pageCount - 1) { S.page++; renderResultBar(); renderGrid(); }
      });
      prev.disabled = S.page <= 0;
      next.disabled = S.page >= pageCount - 1;
      pager.appendChild(prev);
      pager.appendChild(el('span', '',
        '第 ' + (S.page + 1) + ' / ' + pageCount + ' 頁'));
      pager.appendChild(next);
      resultBar.appendChild(pager);
    }

    function renderGrid() {
      clear(gridWrap);
      var res = S.result;
      if (!res) {
        clearResults('尚無查詢結果');
        return;
      }
      if (res.columns.length === 0) {
        var empty = el('div', 'data-empty');
        empty.appendChild(el('span', 'data-empty-icon', '✅'));
        empty.appendChild(el('div', '', res.affected !== null
          ? '執行完成，影響 ' + fmtInt(res.affected) + ' 列。'
          : '執行完成，此語句沒有回傳結果集。'));
        if (res.message) empty.appendChild(el('div', 'data-hint', res.message));
        gridWrap.appendChild(empty);
        return;
      }
      var rows = sortedResultRows();
      var start = S.page * S.pageSize;
      var pageRows = rows.slice(start, start + S.pageSize);
      var colMeta = {};
      S.currentColumns.forEach(function (c) { colMeta[c.name.toLowerCase()] = c; });
      var table = el('table', 'data-table');
      var thead = el('thead');
      var hrow = el('tr');
      hrow.appendChild(el('th', 'data-rownum', '#'));
      res.columns.forEach(function (col, colIdx) {
        var th = el('th');
        var meta = colMeta[col.name.toLowerCase()];
        var title = col.name;
        th.appendChild(document.createTextNode(title));
        if (meta && meta.pk) {
          th.appendChild(document.createTextNode(' '));
          th.appendChild(badge('PK', 'data-badge-pk', '主鍵'));
        }
        if (meta && meta.fk) {
          th.appendChild(document.createTextNode(' '));
          th.appendChild(badge('FK', 'data-badge-fk',
            '外鍵 → ' + meta.fk.table));
        }
        if (S.sortCol === colIdx && S.sortDir) {
          th.appendChild(el('span', 'data-sort-arrow',
            S.sortDir === 'asc' ? '▲' : '▼'));
        }
        var typeText = col.type || (meta ? meta.type : '');
        if (typeText) th.appendChild(el('span', 'data-th-type', typeText));
        th.title = '點擊排序：' + col.name;
        th.addEventListener('click', function () {
          if (S.sortCol !== colIdx) {
            S.sortCol = colIdx;
            S.sortDir = 'asc';
          } else if (S.sortDir === 'asc') {
            S.sortDir = 'desc';
          } else {
            S.sortCol = -1;
            S.sortDir = '';
          }
          S.page = 0;
          renderResultBar();
          renderGrid();
        });
        th.addEventListener('contextmenu', function (ev) {
          ev.preventDefault();
          columnHeaderMenu(ev, col, colIdx);
        });
        hrow.appendChild(th);
      });
      thead.appendChild(hrow);
      table.appendChild(thead);
      var tbody = el('tbody');
      if (pageRows.length === 0) {
        var erow = el('tr');
        var ecell = el('td', 'data-cell-null', '（查詢成功，但沒有任何列）');
        ecell.colSpan = res.columns.length + 1;
        ecell.style.textAlign = 'center';
        ecell.style.padding = '18px';
        erow.appendChild(ecell);
        tbody.appendChild(erow);
      }
      pageRows.forEach(function (row, pageIdx) {
        var globalIdx = start + pageIdx;
        var tr = el('tr');
        tr.appendChild(el('td', 'data-rownum', String(globalIdx + 1)));
        row.forEach(function (value, colIdx) {
          var td = el('td');
          var kind = valueKind(value);
          if (kind === 'null') {
            td.className = 'data-cell-null';
            td.textContent = 'NULL';
          } else if (kind === 'num' || kind === 'numstr') {
            td.className = 'data-cell-num';
            td.textContent = displayValue(value);
          } else if (kind === 'bool') {
            td.className = 'data-cell-bool ' +
              (value ? 'data-cell-true' : 'data-cell-false');
            td.textContent = displayValue(value);
          } else if (kind === 'blob') {
            td.className = 'data-cell-blob';
            td.textContent = displayValue(value);
          } else {
            td.textContent = displayValue(value);
          }
          td.title = displayValue(value);
          if (S.selCell && S.selCell.row === globalIdx &&
              S.selCell.col === colIdx) {
            td.classList.add('data-cell-sel');
          }
          td.addEventListener('click', function () {
            S.selCell = { row: globalIdx, col: colIdx, value: value };
            var prev = gridWrap.querySelector('.data-cell-sel');
            if (prev) prev.classList.remove('data-cell-sel');
            td.classList.add('data-cell-sel');
          });
          td.addEventListener('dblclick', function () {
            editCell(td, row, colIdx);
          });
          td.addEventListener('contextmenu', function (ev) {
            ev.preventDefault();
            cellMenu(ev, row, colIdx, value);
          });
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      gridWrap.appendChild(table);
    }

    function columnHeaderMenu(ev, col, colIdx) {
      var values = S.result.rows.map(function (r) { return r[colIdx]; });
      var nulls = values.filter(function (v) {
        return v === null || v === undefined;
      }).length;
      var distinct = {};
      values.forEach(function (v) { distinct[displayValue(v)] = true; });
      showMenu(ev.clientX, ev.clientY, [
        { head: '欄位 ' + col.name },
        { label: '升冪排序', icon: '▲', action: function () {
          S.sortCol = colIdx; S.sortDir = 'asc'; S.page = 0;
          renderResultBar(); renderGrid();
        } },
        { label: '降冪排序', icon: '▼', action: function () {
          S.sortCol = colIdx; S.sortDir = 'desc'; S.page = 0;
          renderResultBar(); renderGrid();
        } },
        { sep: true },
        { label: '複製整欄值', icon: '📋', action: function () {
          copyText(values.map(displayValue).join('\n'), function (ok) {
            log(ok ? 'ok' : 'warn', ok ? '已複製欄位 ' + col.name : '複製失敗');
          });
        } },
        { label: '欄位統計', icon: '📊', action: function () {
          var nums = values.map(Number).filter(function (n, i) {
            return values[i] !== null && values[i] !== '' && isFinite(n);
          });
          var lines = [
            '欄位 ' + col.name + '：共 ' + fmtInt(values.length) + ' 列',
            '空值 ' + fmtInt(nulls) + '、相異值 ' +
              fmtInt(Object.keys(distinct).length)
          ];
          if (nums.length > 0) {
            var sum = nums.reduce(function (a, b) { return a + b; }, 0);
            lines.push('數值 ' + fmtInt(nums.length) + ' 個，總和 ' + sum +
              '，平均 ' + (sum / nums.length).toFixed(4) +
              '，最小 ' + Math.min.apply(null, nums) +
              '，最大 ' + Math.max.apply(null, nums));
          }
          log('info', lines.join('；'));
          setBottomTab('console');
        } }
      ]);
    }

    function pkInfo() {
      var pks = S.currentColumns.filter(function (c) { return c.pk; });
      if (!S.currentTable || pks.length === 0 || !S.result) return null;
      var indexes = pks.map(function (pk) {
        for (var i = 0; i < S.result.columns.length; i++) {
          if (S.result.columns[i].name.toLowerCase() === pk.name.toLowerCase()) {
            return i;
          }
        }
        return -1;
      });
      if (indexes.indexOf(-1) !== -1) return null;
      return { cols: pks.map(function (c) { return c.name; }), indexes: indexes };
    }

    function editCell(td, row, colIdx) {
      var col = S.result.columns[colIdx];
      var pk = pkInfo();
      if (!pk) {
        log('warn', '無法直接編輯：需要能對應到單一資料表且結果包含主鍵欄位。' +
          '請改用 UPDATE 語句。');
        showBanner('warn',
          '此結果無法對應主鍵，不能直接編輯儲存格。預覽單一資料表（含主鍵）即可雙擊編輯。');
        return;
      }
      var meta = S.currentColumns.filter(function (c) {
        return c.name.toLowerCase() === col.name.toLowerCase();
      })[0];
      var oldValue = row[colIdx];
      var input = el('input', 'data-cell-editor');
      input.value = oldValue === null || oldValue === undefined
        ? 'NULL' : displayValue(oldValue);
      input.title = 'Enter 儲存、Esc 取消；輸入 NULL 代表空值';
      clear(td);
      td.appendChild(input);
      input.focus();
      input.select();
      var done = false;
      function finish(commit) {
        if (done) return;
        done = true;
        if (!commit) { renderGrid(); return; }
        var newValue = coerceInput(input.value, meta ? meta.type : col.type);
        if (displayValue(newValue) === displayValue(oldValue) &&
            (newValue === null) === (oldValue === null || oldValue === undefined)) {
          renderGrid();
          return;
        }
        var pkValues = pk.indexes.map(function (i) { return row[i]; });
        var sql = buildUpdateSQL(S.currentTable, col.name, newValue,
          pk.cols, pkValues);
        log('info', '儲存格編輯 → ' + sql);
        var outcome = runStatements([sql], { source: 'cell-edit' });
        if (outcome && outcome.ok) {
          row[colIdx] = newValue;
          refreshSchema(false);
          showResultSet(S.resultIndex, { source: 'preview' });
          log('ok', '✓ 已更新 ' + S.currentTable + '.' + col.name);
        } else {
          renderGrid();
        }
      }
      input.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
        else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
        ev.stopPropagation();
      });
      input.addEventListener('blur', function () { finish(true); });
      input.addEventListener('click', function (ev) { ev.stopPropagation(); });
      input.addEventListener('dblclick', function (ev) { ev.stopPropagation(); });
    }

    function cellMenu(ev, row, colIdx, value) {
      var col = S.result.columns[colIdx];
      var pk = pkInfo();
      var items = [
        { head: col.name + ' = ' + displayValue(value) },
        { label: '複製儲存格', icon: '📋', action: function () {
          copyText(value === null || value === undefined ? '' : displayValue(value),
            function (ok) { log(ok ? 'ok' : 'warn', ok ? '已複製儲存格' : '複製失敗'); });
        } },
        { label: '複製整列（TSV）', icon: '📋', action: function () {
          copyText(row.map(function (v) {
            return v === null || v === undefined ? '' : displayValue(v);
          }).join('\t'), function (ok) {
            log(ok ? 'ok' : 'warn', ok ? '已複製整列' : '複製失敗');
          });
        } },
        { label: '複製整列（JSON）', icon: '📋', action: function () {
          var obj = rowsToObjects(S.result.columns, [row])[0];
          copyText(JSON.stringify(obj, null, 2), function (ok) {
            log(ok ? 'ok' : 'warn', ok ? '已複製整列 JSON' : '複製失敗');
          });
        } }
      ];
      if (pk) {
        items.push({ sep: true });
        items.push({ label: '編輯此儲存格', icon: '✏️', action: function () {
          log('info', '請雙擊儲存格進行編輯');
        } });
        items.push({ label: '刪除此列…', icon: '🗑️', danger: true, action: function () {
          var pkValues = pk.indexes.map(function (i) { return row[i]; });
          var sql = buildDeleteSQL(S.currentTable, pk.cols, pkValues);
          confirmDialog('刪除資料列',
            '確定要執行嗎？\n' + sql, '刪除此列', true, function () {
              var outcome = runStatements([sql], { source: 'row-delete' });
              if (outcome && outcome.ok && S.currentTable) {
                previewTable(S.currentTable, true);
              }
            });
        } });
      }
      showMenu(ev.clientX, ev.clientY, items);
    }

    /* ---------- 匯出 ---------- */
    function exportContent(format, columns, rows) {
      if (format === 'csv') {
        return { text: toCSV(columns, rows), mime: 'text/csv;charset=utf-8',
          ext: 'csv' };
      }
      return {
        text: JSON.stringify(rowsToObjects(columns, rows), null, 2),
        mime: 'application/json;charset=utf-8', ext: 'json'
      };
    }

    function exportMenu(ev, format) {
      if (!S.result) return;
      var base = (S.currentTable || 'query-result');
      showMenu(ev.clientX, ev.clientY, [
        { head: '匯出 ' + format.toUpperCase() + '（' +
          fmtInt(S.result.rows.length) + ' 列）' },
        { label: '下載到本機', icon: '⬇️', action: function () {
          var out = exportContent(format, S.result.columns, sortedResultRows());
          var ok = downloadBlob(base + '.' + out.ext, out.text, out.mime);
          log(ok ? 'ok' : 'err', ok
            ? '已下載 ' + base + '.' + out.ext
            : '下載失敗（瀏覽器不支援）');
        } },
        { label: '存到虛擬檔案系統…', icon: '💾', action: function () {
          var out = exportContent(format, S.result.columns, sortedResultRows());
          promptDialog('儲存匯出檔案', '路徑',
            '~/Documents/' + base + '.' + out.ext,
            '檔案會存進 WhiskyBoss OS 的虛擬檔案系統，可在檔案總管開啟。',
            function (path) {
              try {
                fsWrite(path, out.text);
                log('ok', '已儲存到 ' + path + '（' + fmtBytes(out.text.length) + '）');
                notify('SQL 資料庫', '已匯出到 ' + path);
              } catch (err) {
                log('err', '儲存失敗：' + err.message);
              }
            });
        } }
      ]);
    }

    function exportTable(t, format) {
      if (!requireDb()) return;
      try {
        var res = execStatement('SELECT * FROM ' + quoteIdent(t.name), []);
        var out = exportContent(format, res.columns, res.rows);
        promptDialog('匯出資料表 ' + t.name, '路徑',
          '~/Documents/' + t.name + '.' + out.ext,
          '共 ' + fmtInt(res.rows.length) + ' 列。取消可改按下方「下載到本機」。',
          function (path) {
            try {
              fsWrite(path, out.text);
              log('ok', '已匯出 ' + t.name + ' 到 ' + path);
              notify('SQL 資料庫', '已匯出 ' + t.name);
            } catch (err) {
              log('err', '匯出失敗：' + err.message);
            }
          });
      } catch (err) {
        log('err', '匯出 ' + t.name + ' 失敗：' + err.message);
      }
    }

    /* ---------- ER 圖 ---------- */
    var erBar = el('div', 'data-er-bar');
    var erScroll = el('div', 'data-er-scroll');
    erView.appendChild(erBar);
    erView.appendChild(erScroll);
    erBar.appendChild(el('span', '', '🕸️ ER 關係圖（拖曳資料表標題可移動）'));
    erBar.appendChild(el('span', 'data-sep'));
    erBar.appendChild(btn('🔄 自動排版', 'data-btn-sm', '', function () {
      S.erPositions = {};
      renderER();
    }));
    erBar.appendChild(btn('−', 'data-btn-sm', '縮小', function () {
      S.erZoom = Math.max(0.4, S.erZoom - 0.1);
      renderER();
    }));
    var erZoomLabel = el('span', '', '100%');
    erBar.appendChild(erZoomLabel);
    erBar.appendChild(btn('+', 'data-btn-sm', '放大', function () {
      S.erZoom = Math.min(1.8, S.erZoom + 0.1);
      renderER();
    }));
    erBar.appendChild(btn('⟳ 重新整理', 'data-btn-sm', '', function () {
      refreshSchema(true);
      renderER();
    }));
    erBar.appendChild(el('span', 'data-spacer'));
    erBar.appendChild(btn('✕ 關閉 ER 圖', 'data-btn-sm', '', function () {
      setView('query');
    }));

    function renderER() {
      clear(erScroll);
      erZoomLabel.textContent = Math.round(S.erZoom * 100) + '%';
      var tables = S.tables.filter(function (t) { return t.type === 'table'; });
      if (tables.length === 0) {
        var empty = el('div', 'data-empty');
        empty.appendChild(el('span', 'data-empty-icon', '🕸️'));
        empty.appendChild(el('div', '',
          '尚無資料表可繪製 ER 圖。先建立資料表或載入示範資料庫（示意資料）。'));
        erScroll.appendChild(empty);
        return;
      }
      var layout = erLayout(tables, S.erPositions);
      S.erPositions = layout.positions;
      var canvas = el('div', 'data-er-canvas');
      canvas.style.width = layout.width + 'px';
      canvas.style.height = layout.height + 'px';
      canvas.style.transform = 'scale(' + S.erZoom + ')';
      var svgNS = 'http://www.w3.org/2000/svg';
      var svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('class', 'data-er-svg');
      svg.setAttribute('width', String(layout.width));
      svg.setAttribute('height', String(layout.height));
      var defs = document.createElementNS(svgNS, 'defs');
      var marker = document.createElementNS(svgNS, 'marker');
      marker.setAttribute('id', 'data-er-arrow');
      marker.setAttribute('viewBox', '0 0 10 10');
      marker.setAttribute('refX', '9');
      marker.setAttribute('refY', '5');
      marker.setAttribute('markerWidth', '7');
      marker.setAttribute('markerHeight', '7');
      marker.setAttribute('orient', 'auto-start-reverse');
      var arrowPath = document.createElementNS(svgNS, 'path');
      arrowPath.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
      arrowPath.setAttribute('fill', '#38bdf8');
      marker.appendChild(arrowPath);
      defs.appendChild(marker);
      svg.appendChild(defs);
      canvas.appendChild(svg);

      var edges = erEdges(tables);
      var lineEls = [];
      function anchor(tableName, side) {
        var p = S.erPositions[tableName];
        var t = findTable(tableName);
        var h = erBoxHeight(t ? t.columns.length : 0);
        if (!p) return { x: 0, y: 0 };
        return {
          x: side === 'right' ? p.x + ER_BOX_W : p.x,
          y: p.y + Math.min(h / 2, ER_HEAD_H + 30)
        };
      }
      function drawEdge(edge, pathEl, labelEl) {
        var from = S.erPositions[edge.fromTable];
        var to = S.erPositions[edge.toTable];
        if (!from || !to) {
          pathEl.setAttribute('d', '');
          labelEl.textContent = '';
          return;
        }
        var fromRight = from.x <= to.x;
        var a = anchor(edge.fromTable, fromRight ? 'right' : 'left');
        var b = anchor(edge.toTable, fromRight ? 'left' : 'right');
        var bend = Math.max(36, Math.abs(b.x - a.x) / 2);
        var c1x = a.x + (fromRight ? bend : -bend);
        var c2x = b.x + (fromRight ? -bend : bend);
        pathEl.setAttribute('d',
          'M ' + a.x + ' ' + a.y +
          ' C ' + c1x + ' ' + a.y + ', ' + c2x + ' ' + b.y +
          ', ' + b.x + ' ' + b.y);
        labelEl.setAttribute('x', String((a.x + b.x) / 2));
        labelEl.setAttribute('y', String((a.y + b.y) / 2 - 5));
        labelEl.setAttribute('text-anchor', 'middle');
        labelEl.textContent = edge.fromColumn +
          (edge.toColumn ? ' → ' + edge.toColumn : '');
      }
      edges.forEach(function (edge) {
        if (edge.missing) return;
        var pathEl = document.createElementNS(svgNS, 'path');
        pathEl.setAttribute('class', 'data-er-line');
        pathEl.setAttribute('marker-end', 'url(#data-er-arrow)');
        var labelEl = document.createElementNS(svgNS, 'text');
        labelEl.setAttribute('class', 'data-er-line-label');
        svg.appendChild(pathEl);
        svg.appendChild(labelEl);
        lineEls.push({ edge: edge, path: pathEl, label: labelEl });
        drawEdge(edge, pathEl, labelEl);
      });
      function redrawLines() {
        lineEls.forEach(function (item) {
          drawEdge(item.edge, item.path, item.label);
        });
      }

      tables.forEach(function (t) {
        var pos = S.erPositions[t.name];
        var box = el('div', 'data-er-box' +
          (S.selectedTable === t.name ? ' data-sel' : ''));
        box.style.left = pos.x + 'px';
        box.style.top = pos.y + 'px';
        var head = el('div', 'data-er-head');
        head.appendChild(el('span', '', '🗄️'));
        var title = el('span', '', t.name);
        title.title = t.name + '（雙擊預覽資料）';
        head.appendChild(title);
        if (t.rowCount !== null && t.rowCount !== undefined) {
          head.appendChild(el('span', 'data-er-count', fmtInt(t.rowCount) + ' 列'));
        }
        box.appendChild(head);
        t.columns.slice(0, ER_MAX_COLS).forEach(function (c) {
          var row = el('div', 'data-er-col');
          row.appendChild(el('span', 'data-col-name', c.name));
          if (c.pk) row.appendChild(badge('PK', 'data-badge-pk', '主鍵'));
          if (c.fk) {
            row.appendChild(badge('FK', 'data-badge-fk',
              '→ ' + c.fk.table + (c.fk.column ? '.' + c.fk.column : '')));
          }
          row.appendChild(el('span', 'data-col-type', c.type || ''));
          box.appendChild(row);
        });
        if (t.columns.length > ER_MAX_COLS) {
          box.appendChild(el('div', 'data-er-more',
            '… 還有 ' + (t.columns.length - ER_MAX_COLS) + ' 個欄位'));
        }
        if (t.columns.length === 0) {
          box.appendChild(el('div', 'data-er-more', '（無欄位資訊）'));
        }
        head.addEventListener('dblclick', function () {
          previewTable(t.name);
        });
        head.addEventListener('contextmenu', function (ev) {
          ev.preventDefault();
          tableMenu(ev.clientX, ev.clientY, t);
        });
        head.addEventListener('pointerdown', function (ev) {
          if (ev.button !== 0) return;
          ev.preventDefault();
          S.selectedTable = t.name;
          var startX = ev.clientX;
          var startY = ev.clientY;
          var origX = S.erPositions[t.name].x;
          var origY = S.erPositions[t.name].y;
          function onMove(moveEv) {
            var nx = Math.max(0, origX + (moveEv.clientX - startX) / S.erZoom);
            var ny = Math.max(0, origY + (moveEv.clientY - startY) / S.erZoom);
            S.erPositions[t.name] = { x: nx, y: ny };
            box.style.left = nx + 'px';
            box.style.top = ny + 'px';
            redrawLines();
          }
          function onUp() {
            document.removeEventListener('pointermove', onMove);
            document.removeEventListener('pointerup', onUp);
            renderTree();
          }
          document.addEventListener('pointermove', onMove);
          document.addEventListener('pointerup', onUp);
        });
        canvas.appendChild(box);
      });
      erScroll.appendChild(canvas);
      var missing = edges.filter(function (e) { return e.missing; });
      if (missing.length > 0) {
        log('warn', 'ER 圖：' + missing.length +
          ' 個外鍵指向不存在的資料表（' +
          missing.map(function (e) { return e.toTable; }).join(', ') + '）');
      }
    }

    /* ---------- 歷史紀錄面板 ---------- */
    function renderHistory() {
      clear(rightList);
      rightDetail.style.display = 'none';
      var toolbarRow = el('div', 'data-field');
      toolbarRow.style.margin = '2px 2px 8px';
      var starOnly = el('label', 'data-check');
      var starBox = el('input');
      starBox.type = 'checkbox';
      starBox.checked = !!S.historyStarOnly;
      starBox.addEventListener('change', function () {
        S.historyStarOnly = starBox.checked;
        renderHistory();
      });
      starOnly.appendChild(starBox);
      starOnly.appendChild(el('span', '', '只看星號'));
      toolbarRow.appendChild(starOnly);
      toolbarRow.appendChild(el('span', 'data-spacer'));
      toolbarRow.appendChild(btn('🗑️ 清除全部', 'data-btn-sm', '', function () {
        confirmDialog('清除歷史紀錄',
          '確定要清除全部 ' + S.history.length + ' 筆查詢歷史嗎？（星號也會清除）',
          '清除', true, function () {
            S.history = [];
            storageSet('data-sql-history', S.history);
            renderHistory();
          });
      }));
      rightList.appendChild(toolbarRow);
      var items = filterHistory(S.history, rightFilter.value, S.historyStarOnly);
      if (items.length === 0) {
        var empty = el('div', 'data-empty');
        empty.appendChild(el('span', 'data-empty-icon', '🕘'));
        empty.appendChild(el('div', '', S.history.length === 0
          ? '尚無查詢歷史。執行查詢後會自動記錄在這裡。'
          : '沒有符合篩選的歷史紀錄。'));
        rightList.appendChild(empty);
        return;
      }
      items.forEach(function (h) {
        var item = el('div', 'data-list-item');
        item.title = '點擊載入編輯器，雙擊直接執行';
        var sqlEl = el('div', 'data-hist-sql', h.sql);
        item.appendChild(sqlEl);
        var meta = el('div', 'data-hist-meta');
        var star = el('button', 'data-star' + (h.starred ? ' data-on' : ''),
          h.starred ? '★' : '☆');
        star.type = 'button';
        star.title = h.starred ? '取消星號' : '標記星號（保留）';
        star.addEventListener('click', function (ev) {
          ev.stopPropagation();
          h.starred = !h.starred;
          storageSet('data-sql-history', S.history);
          renderHistory();
        });
        meta.appendChild(star);
        meta.appendChild(badge(h.ok ? '成功' : '失敗',
          h.ok ? 'data-badge-ok' : 'data-badge-err'));
        meta.appendChild(el('span', '', relTime(h.time)));
        if (h.ms !== null && h.ms !== undefined) {
          meta.appendChild(el('span', '', fmtMs(h.ms)));
        }
        if (h.rows !== null && h.rows !== undefined && h.rows > 0) {
          meta.appendChild(el('span', '', fmtInt(h.rows) + ' 列'));
        }
        meta.appendChild(el('span', 'data-spacer'));
        var del = btn('✕', 'data-btn-sm data-icon-btn', '刪除這筆', function (ev) {
          ev.stopPropagation();
          S.history = S.history.filter(function (x) { return x !== h; });
          storageSet('data-sql-history', S.history);
          renderHistory();
        });
        meta.appendChild(del);
        item.appendChild(meta);
        item.addEventListener('click', function () {
          setEditorText(h.sql, true);
          setView('query');
        });
        item.addEventListener('dblclick', function () {
          setEditorText(h.sql, false);
          setView('query');
          runEditor(true);
        });
        rightList.appendChild(item);
      });
    }

    /* ---------- 函數說明面板 ---------- */
    function renderFunctions() {
      clear(rightList);
      var deps = depsStatus();
      if (!deps.functions || deps.functions.list === undefined) {
        var empty = el('div', 'data-empty');
        empty.appendChild(el('span', 'data-empty-icon', 'ƒx'));
        empty.appendChild(el('div', '',
          '函數說明模組（KOS.data.sqlFunctions）尚未載入。'));
        empty.appendChild(btn('重新檢查', 'data-btn-ghost', '', renderFunctions));
        rightList.appendChild(empty);
        return;
      }
      var all = normalizeFunctions(deps.functions.list);
      var q = trim(rightFilter.value).toLowerCase();
      var categories = [];
      all.forEach(function (f) {
        if (categories.indexOf(f.category) === -1) categories.push(f.category);
      });
      if (categories.length > 1) {
        var catRow = el('div', 'data-field');
        catRow.style.margin = '2px 2px 8px';
        var catSelect = el('select', 'data-select');
        var allOpt = el('option', '', '全部分類（' + all.length + '）');
        allOpt.value = '';
        catSelect.appendChild(allOpt);
        categories.forEach(function (cat) {
          var count = all.filter(function (f) { return f.category === cat; }).length;
          var opt = el('option', '', cat + '（' + count + '）');
          opt.value = cat;
          if (S.fnCategory === cat) opt.selected = true;
          catSelect.appendChild(opt);
        });
        catSelect.addEventListener('change', function () {
          S.fnCategory = catSelect.value;
          renderFunctions();
        });
        catRow.appendChild(catSelect);
        rightList.appendChild(catRow);
      }
      var items = all.filter(function (f) {
        if (S.fnCategory && f.category !== S.fnCategory) return false;
        if (!q) return true;
        return f.name.toLowerCase().indexOf(q) !== -1 ||
          f.description.toLowerCase().indexOf(q) !== -1 ||
          f.signature.toLowerCase().indexOf(q) !== -1;
      });
      if (items.length === 0) {
        var none = el('div', 'data-empty', '沒有符合的函數。');
        rightList.appendChild(none);
        return;
      }
      items.forEach(function (f) {
        var item = el('div', 'data-list-item' +
          (S.selectedFn === f.name ? ' data-sel' : ''));
        item.title = '點擊看說明，雙擊插入編輯器';
        var head = el('div');
        head.appendChild(el('span', 'data-fn-name', f.name));
        head.appendChild(document.createTextNode(' '));
        head.appendChild(badge(f.category, ''));
        item.appendChild(head);
        if (f.signature) item.appendChild(el('div', 'data-fn-sig', f.signature));
        if (f.description) {
          var desc = el('div', 'data-fn-desc', f.description);
          desc.style.display = '-webkit-box';
          desc.style.webkitLineClamp = '2';
          desc.style.webkitBoxOrient = 'vertical';
          desc.style.overflow = 'hidden';
          item.appendChild(desc);
        }
        item.addEventListener('click', function () {
          S.selectedFn = f.name;
          renderFunctions();
          showFunctionDetail(f);
        });
        item.addEventListener('dblclick', function () {
          insertFunction(f);
        });
        rightList.appendChild(item);
      });
    }

    function insertFunction(f) {
      setView('query');
      insertAtCursor(f.name + '()');
      var pos = (ta.selectionStart || 1) - 1;
      ta.setSelectionRange(pos, pos);
      log('info', '已插入函數 ' + f.name + '()');
    }

    function showFunctionDetail(f) {
      clear(rightDetail);
      rightDetail.style.display = '';
      var head = el('div');
      head.appendChild(el('span', 'data-fn-name', f.name));
      head.appendChild(document.createTextNode(' '));
      head.appendChild(badge(f.category, ''));
      rightDetail.appendChild(head);
      if (f.signature) {
        rightDetail.appendChild(el('pre', 'data-code', f.signature));
      }
      if (f.description) {
        rightDetail.appendChild(el('p', '', f.description));
      }
      if (f.example) {
        rightDetail.appendChild(el('div', 'data-hint', '範例：'));
        rightDetail.appendChild(el('pre', 'data-code', f.example));
      }
      var row = el('div', 'data-field');
      row.appendChild(btn('插入編輯器', 'data-btn-sm data-btn-primary', '',
        function () { insertFunction(f); }));
      if (f.example) {
        row.appendChild(btn('執行範例', 'data-btn-sm', '', function () {
          setEditorText(f.example.replace(/;?\s*$/, ';'), false);
          setView('query');
          runEditor(true);
        }));
      }
      row.appendChild(btn('複製簽名', 'data-btn-sm', '', function () {
        copyText(f.signature || f.name, function (ok) {
          log(ok ? 'ok' : 'warn', ok ? '已複製函數簽名' : '複製失敗');
        });
      }));
      rightDetail.appendChild(row);
    }

    /* ---------- 檔案開啟 / 儲存 ---------- */
    function listVfsFiles(dir, exts) {
      var entries = fsList(dir);
      return entries.filter(function (e) {
        if (e.type === 'dir') return false;
        var lower = e.name.toLowerCase();
        return exts.some(function (ext) {
          return lower.slice(-ext.length) === ext;
        });
      });
    }

    function filePickerBody(api, opts) {
      var dirField = el('div', 'data-field');
      dirField.appendChild(el('label', '', '目錄'));
      var dirInput = el('input', 'data-input');
      dirInput.value = opts.dir || '~/Documents';
      dirField.appendChild(dirInput);
      var browseBtn = btn('瀏覽', '', '', function () { renderList(); });
      dirField.appendChild(browseBtn);
      api.body.appendChild(dirField);
      var listHost = el('div', 'data-file-list');
      api.body.appendChild(listHost);
      var pathField = el('div', 'data-field');
      pathField.appendChild(el('label', '', opts.pathLabel || '路徑'));
      var pathInput = el('input', 'data-input');
      pathInput.value = opts.initialPath || '';
      pathField.appendChild(pathInput);
      api.body.appendChild(pathField);
      if (opts.hint) api.body.appendChild(el('p', 'data-hint', opts.hint));
      function renderList() {
        clear(listHost);
        var files = listVfsFiles(dirInput.value.trim() || '~/Documents', opts.exts);
        if (files.length === 0) {
          listHost.appendChild(el('div', 'data-empty',
            '此目錄沒有 ' + opts.exts.join(' / ') + ' 檔案'));
          return;
        }
        files.forEach(function (f) {
          var row = el('div', 'data-file-item');
          row.appendChild(el('span', '', f.name.toLowerCase().slice(-4) === '.sql'
            ? '📝' : '🗄️'));
          row.appendChild(el('span', '', f.name));
          row.appendChild(el('span', 'data-file-size',
            fmtBytes(f.size || 0) +
            (f.mtime ? ' · ' + relTime(f.mtime) : '')));
          row.addEventListener('click', function () {
            var base = dirInput.value.trim().replace(/\/$/, '');
            pathInput.value = base + '/' + f.name;
            listHost.querySelectorAll('.data-file-item').forEach(function (n) {
              n.classList.remove('data-sel');
            });
            row.classList.add('data-sel');
          });
          row.addEventListener('dblclick', function () {
            pathInput.value = dirInput.value.trim().replace(/\/$/, '') + '/' + f.name;
            if (opts.onPick) opts.onPick(pathInput.value.trim(), api.close);
          });
          listHost.appendChild(row);
        });
      }
      renderList();
      dirInput.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') renderList();
      });
      return { pathInput: pathInput, dirInput: dirInput };
    }

    function openFileDialog() {
      openModal('📂 開啟檔案', function (api) {
        var picker = filePickerBody(api, {
          exts: ['.kdb.json', '.sql', '.json'],
          pathLabel: '檔案路徑',
          hint: '.kdb.json 會載入為資料庫；.sql 會載入編輯器（不自動執行）。',
          onPick: function (path, close) { close(); openPath(path); }
        });
        api.addButton('取消', '', function (close) { close(); });
        api.addButton('開啟', 'data-btn-primary', function (close) {
          var path = picker.pathInput.value.trim();
          if (!path) { picker.pathInput.focus(); return; }
          close();
          openPath(path);
        });
      });
    }

    function openPath(path) {
      var lower = path.toLowerCase();
      try {
        if (lower.slice(-4) === '.sql') {
          var text = fsRead(path);
          setEditorText(text, true);
          setView('query');
          log('ok', '已開啟 SQL 檔案 ' + path + '（' + fmtBytes(text.length) + '）');
          return;
        }
        loadDatabaseFromPath(path);
      } catch (err) {
        log('err', '開啟 ' + path + ' 失敗：' + err.message);
        showBanner('err', '開啟檔案失敗：' + err.message);
      }
    }

    function loadDatabaseFromPath(path) {
      var deps = depsStatus();
      var name = path.replace(/^.*\//, '').replace(/\.kdb\.json$/i, '')
        .replace(/\.json$/i, '');
      function finish(db) {
        if (!db) throw new Error('無法解析資料庫檔案');
        adoptDb(db, name || '未命名資料庫', path);
        clearResults('資料庫已載入，點左側資料表預覽或輸入查詢');
        log('ok', '已載入資料庫 ' + path);
        notify('SQL 資料庫', '已載入「' + S.dbName + '」');
        persistLastDb();
      }
      /* 優先用引擎的 loadFromVFS，其次讀檔 + deserialize */
      if (S.db && typeof S.db.loadFromVFS === 'function') {
        var ret = S.db.loadFromVFS(path);
        if (ret && typeof ret.then === 'function') {
          ret.then(function () { finish(S.db); }, function (err) {
            log('err', '載入失敗：' + err.message);
          });
          return;
        }
        finish(ret && typeof ret === 'object' ? ret : S.db);
        return;
      }
      if (!deps.sql || typeof deps.sql.deserialize !== 'function') {
        if (!requireDb()) return;
        if (S.db && typeof S.db.loadFromVFS === 'function') {
          loadDatabaseFromPath(path);
          return;
        }
        throw new Error('引擎未提供 deserialize / loadFromVFS');
      }
      var text = fsRead(path);
      var db = null;
      try { db = deps.sql.deserialize(text); } catch (e1) {
        db = deps.sql.deserialize(JSON.parse(text));
      }
      finish(db);
    }

    function saveDatabaseDialog() {
      if (!requireDb()) return;
      var initial = S.dbPath ||
        '~/Documents/' + S.dbName.replace(/[\\/:*?"<>|]/g, '_') + '.kdb.json';
      openModal('💾 儲存資料庫', function (api) {
        var picker = filePickerBody(api, {
          exts: ['.kdb.json', '.json'],
          initialPath: initial,
          pathLabel: '儲存路徑',
          hint: '資料庫會序列化為 JSON 存進虛擬檔案系統，之後可用「開啟」載回。'
        });
        api.addButton('取消', '', function (close) { close(); });
        api.addButton('下載到本機', '', function (close) {
          var text = serializeDb();
          if (text === null) {
            log('err', '引擎未提供 serialize，無法匯出');
            return;
          }
          close();
          var ok = downloadBlob(
            S.dbName.replace(/[\\/:*?"<>|]/g, '_') + '.kdb.json',
            text, 'application/json;charset=utf-8');
          log(ok ? 'ok' : 'err', ok ? '已下載資料庫 JSON' : '下載失敗');
        });
        api.addButton('儲存', 'data-btn-primary', function (close) {
          var path = picker.pathInput.value.trim();
          if (!path) { picker.pathInput.focus(); return; }
          close();
          saveDatabaseToPath(path);
        });
      });
    }

    function saveDatabaseToPath(path) {
      try {
        var done = function () {
          S.dbPath = path;
          S.dirty = false;
          renderStatus();
          persistLastDb();
          log('ok', '資料庫已儲存到 ' + path);
          notify('SQL 資料庫', '已儲存到 ' + path);
        };
        if (S.db && typeof S.db.saveToVFS === 'function') {
          var ret = S.db.saveToVFS(path);
          if (ret && typeof ret.then === 'function') {
            ret.then(done, function (err) {
              log('err', '儲存失敗：' + err.message);
              fallbackSave();
            });
            return;
          }
          done();
          return;
        }
        fallbackSave();
        function fallbackSave() {
          var text = serializeDb();
          if (text === null) {
            throw new Error('引擎未提供 serialize / saveToVFS');
          }
          fsWrite(path, text);
          done();
          log('info', '檔案大小 ' + fmtBytes(text.length));
        }
      } catch (err) {
        log('err', '儲存資料庫失敗：' + err.message);
        showBanner('err', '儲存失敗：' + err.message);
      }
    }

    function saveSqlDialog() {
      if (trim(ta.value) === '') {
        log('warn', '編輯器是空的，沒有 SQL 可儲存');
        return;
      }
      openModal('💾 儲存 SQL', function (api) {
        var picker = filePickerBody(api, {
          exts: ['.sql'],
          initialPath: '~/Documents/query.sql',
          pathLabel: '儲存路徑',
          hint: '存成 .sql 後可在檔案總管或本應用重新開啟。'
        });
        api.addButton('取消', '', function (close) { close(); });
        api.addButton('下載到本機', '', function (close) {
          close();
          var ok = downloadBlob('query.sql', ta.value,
            'text/plain;charset=utf-8');
          log(ok ? 'ok' : 'err', ok ? '已下載 query.sql' : '下載失敗');
        });
        api.addButton('儲存', 'data-btn-primary', function (close) {
          var path = picker.pathInput.value.trim();
          if (!path) { picker.pathInput.focus(); return; }
          if (path.toLowerCase().slice(-4) !== '.sql') path += '.sql';
          close();
          try {
            fsWrite(path, ta.value);
            log('ok', 'SQL 已儲存到 ' + path);
            notify('SQL 資料庫', 'SQL 已儲存到 ' + path);
          } catch (err) {
            log('err', '儲存 SQL 失敗：' + err.message);
          }
        });
      });
    }

    /* ---------- 新增一列表單 ---------- */
    function insertRowDialog(t) {
      if (t.columns.length === 0) {
        log('warn', '「' + t.name + '」沒有欄位資訊，無法產生表單');
        return;
      }
      openModal('📝 新增一列 — ' + t.name, function (api) {
        api.body.appendChild(el('p', 'data-hint',
          '留空的欄位會以 NULL 寫入（有預設值時可勾選「用預設值」略過）。' +
          '輸入 NULL 也代表空值。'));
        var fields = t.columns.map(function (c) {
          var field = el('div', 'data-field');
          var label = el('label', '', c.name);
          if (c.pk) label.appendChild(badge('PK', 'data-badge-pk'));
          if (c.notNull) label.appendChild(badge('NN', 'data-badge-nn'));
          field.appendChild(label);
          var input = el('input', 'data-input');
          input.placeholder = c.type || 'TEXT';
          field.appendChild(input);
          var skipLabel = el('label', 'data-check');
          var skip = el('input');
          skip.type = 'checkbox';
          skipLabel.appendChild(skip);
          skipLabel.appendChild(el('span', '', '略過'));
          field.appendChild(skipLabel);
          api.body.appendChild(field);
          return { col: c, input: input, skip: skip };
        });
        api.addButton('取消', '', function (close) { close(); });
        api.addButton('產生 INSERT 到編輯器', '', function (close) {
          var built = buildFromForm();
          if (!built) return;
          close();
          setEditorText(built, true);
          setView('query');
        });
        api.addButton('直接新增', 'data-btn-primary', function (close) {
          var built = buildFromForm();
          if (!built) return;
          close();
          var outcome = runStatements([built], { source: 'insert-row' });
          if (outcome && outcome.ok) previewTable(t.name, true);
        });
        function buildFromForm() {
          var cols = [];
          var vals = [];
          fields.forEach(function (f) {
            if (f.skip.checked) return;
            cols.push(f.col.name);
            vals.push(f.input.value === ''
              ? null : coerceInput(f.input.value, f.col.type));
          });
          if (cols.length === 0) {
            log('warn', '全部欄位都被略過，沒有可新增的內容');
            return null;
          }
          return buildInsertSQL(t.name, cols, vals);
        }
      });
    }

    /* ---------- 建立資料表精靈 ---------- */
    function createTableWizard() {
      if (!requireDb()) return;
      var columns = [
        { name: 'id', type: 'INTEGER', pk: true, notNull: false,
          unique: false, def: '', fkTable: '', fkColumn: '' },
        { name: 'name', type: 'TEXT', pk: false, notNull: true,
          unique: false, def: '', fkTable: '', fkColumn: '' },
        { name: 'created_at', type: 'DATETIME', pk: false, notNull: false,
          unique: false, def: 'CURRENT_TIMESTAMP', fkTable: '', fkColumn: '' }
      ];
      openModal('➕ 建立資料表', function (api) {
        var nameField = el('div', 'data-field');
        nameField.appendChild(el('label', '', '資料表名稱'));
        var nameInput = el('input', 'data-input');
        nameInput.value = 'new_table';
        nameField.appendChild(nameInput);
        var ineLabel = el('label', 'data-check');
        var ineBox = el('input');
        ineBox.type = 'checkbox';
        ineBox.checked = true;
        ineLabel.appendChild(ineBox);
        ineLabel.appendChild(el('span', '', 'IF NOT EXISTS'));
        nameField.appendChild(ineLabel);
        api.body.appendChild(nameField);

        var grid = el('div', 'data-wizard-cols');
        api.body.appendChild(grid);
        var addRowBtn = btn('＋ 新增欄位', 'data-btn-ghost', '', function () {
          columns.push({ name: 'col_' + (columns.length + 1), type: 'TEXT',
            pk: false, notNull: false, unique: false, def: '',
            fkTable: '', fkColumn: '' });
          renderRows();
        });
        var addWrap = el('div', 'data-field');
        addWrap.appendChild(addRowBtn);
        addWrap.appendChild(el('span', 'data-hint',
          'PK 可多選（複合主鍵）；FK 欄填「資料表.欄位」'));
        api.body.appendChild(addWrap);
        api.body.appendChild(el('div', 'data-hint', 'DDL 預覽：'));
        var preview = el('pre', 'data-code', '');
        api.body.appendChild(preview);

        function currentDDL() {
          var cols = columns
            .filter(function (c) { return trim(c.name) !== ''; })
            .map(function (c) {
              var fk = null;
              if (trim(c.fkTable) !== '') {
                fk = { table: trim(c.fkTable), column: trim(c.fkColumn) };
              }
              return { name: trim(c.name), type: c.type, pk: c.pk,
                notNull: c.notNull, unique: c.unique,
                def: trim(c.def) === '' ? null : c.def, fk: fk };
            });
          return buildCreateTableDDL(trim(nameInput.value) || 'new_table',
            cols, ineBox.checked);
        }
        function refreshPreview() {
          preview.textContent = currentDDL();
        }
        nameInput.addEventListener('input', refreshPreview);
        ineBox.addEventListener('change', refreshPreview);

        function renderRows() {
          clear(grid);
          var head = el('div', 'data-wizard-row data-wizard-head');
          ['', '欄位名稱', '型別', 'PK', 'NN', 'UQ', '預設值 / FK', '']
            .forEach(function (h) { head.appendChild(el('span', '', h)); });
          grid.appendChild(head);
          columns.forEach(function (c, idx) {
            var row = el('div', 'data-wizard-row');
            var handle = el('span', 'data-drag-handle', '↕');
            handle.title = '上移 / 下移';
            handle.addEventListener('click', function () {
              if (idx === 0) return;
              columns.splice(idx, 1);
              columns.splice(idx - 1, 0, c);
              renderRows();
            });
            row.appendChild(handle);
            var nameEl = el('input', 'data-input');
            nameEl.value = c.name;
            nameEl.addEventListener('input', function () {
              c.name = nameEl.value;
              refreshPreview();
            });
            row.appendChild(nameEl);
            var typeEl = el('select', 'data-select');
            COLUMN_TYPES.forEach(function (type) {
              var opt = el('option', '', type);
              opt.value = type;
              if (type === c.type) opt.selected = true;
              typeEl.appendChild(opt);
            });
            typeEl.addEventListener('change', function () {
              c.type = typeEl.value;
              refreshPreview();
            });
            row.appendChild(typeEl);
            [['pk', '主鍵'], ['notNull', 'NOT NULL'], ['unique', 'UNIQUE']]
              .forEach(function (pair) {
                var label = el('label', 'data-check');
                var box = el('input');
                box.type = 'checkbox';
                box.checked = !!c[pair[0]];
                box.title = pair[1];
                box.addEventListener('change', function () {
                  c[pair[0]] = box.checked;
                  refreshPreview();
                });
                label.appendChild(box);
                row.appendChild(label);
              });
            var defWrap = el('div');
            defWrap.className = 'data-wizard-default';
            defWrap.style.display = 'flex';
            defWrap.style.gap = '4px';
            var defEl = el('input', 'data-input');
            defEl.placeholder = '預設值';
            defEl.value = c.def;
            defEl.addEventListener('input', function () {
              c.def = defEl.value;
              refreshPreview();
            });
            var fkEl = el('input', 'data-input');
            fkEl.placeholder = 'FK 表.欄';
            fkEl.value = c.fkTable
              ? c.fkTable + (c.fkColumn ? '.' + c.fkColumn : '') : '';
            fkEl.addEventListener('input', function () {
              var parts = fkEl.value.split('.');
              c.fkTable = parts[0] || '';
              c.fkColumn = parts.slice(1).join('.') || '';
              refreshPreview();
            });
            defWrap.appendChild(defEl);
            defWrap.appendChild(fkEl);
            row.appendChild(defWrap);
            row.appendChild(btn('✕', 'data-btn-sm data-icon-btn', '移除欄位',
              function () {
                columns.splice(idx, 1);
                renderRows();
              }));
            grid.appendChild(row);
          });
          refreshPreview();
        }
        renderRows();

        function validate() {
          var tableName = trim(nameInput.value);
          if (!isValidIdent(tableName)) {
            log('err', '資料表名稱不合法：「' + tableName + '」');
            return null;
          }
          if (findTable(tableName) && !ineBox.checked) {
            log('err', '資料表「' + tableName + '」已存在');
            return null;
          }
          var names = columns.map(function (c) { return trim(c.name); })
            .filter(Boolean);
          if (names.length === 0) {
            log('err', '至少需要一個欄位');
            return null;
          }
          var dup = names.filter(function (n, i) {
            return names.indexOf(n) !== i;
          });
          if (dup.length > 0) {
            log('err', '欄位名稱重複：' + dup.join(', '));
            return null;
          }
          var bad = names.filter(function (n) { return !isValidIdent(n); });
          if (bad.length > 0) {
            log('err', '欄位名稱不合法：' + bad.join(', '));
            return null;
          }
          return tableName;
        }

        api.addButton('取消', '', function (close) { close(); });
        api.addButton('DDL 放入編輯器', '', function (close) {
          if (!validate()) return;
          close();
          setEditorText(currentDDL(), true);
          setView('query');
        });
        api.addButton('建立資料表', 'data-btn-primary', function (close) {
          var tableName = validate();
          if (!tableName) return;
          var ddl = currentDDL();
          close();
          var outcome = runStatements([ddl], { source: 'create-table' });
          if (outcome && outcome.ok) {
            S.expanded[tableName] = true;
            refreshSchema(false);
            previewTable(tableName);
            notify('SQL 資料庫', '已建立資料表「' + tableName + '」');
          }
        });
      }, { wide: true });
    }

    /* ---------- 匯入 CSV ---------- */
    function importCsvDialog() {
      if (!requireDb()) return;
      openModal('⬆️ 匯入 CSV', function (api) {
        var sourceTabs = el('div', 'data-field');
        var pasteBtn = btn('貼上內容', 'data-btn-ghost data-on', '', function () {
          setSource('paste');
        });
        var vfsBtn = btn('虛擬檔案系統', 'data-btn-ghost', '', function () {
          setSource('vfs');
        });
        var fileBtn = btn('本機檔案', 'data-btn-ghost', '', function () {
          setSource('file');
        });
        sourceTabs.appendChild(pasteBtn);
        sourceTabs.appendChild(vfsBtn);
        sourceTabs.appendChild(fileBtn);
        api.body.appendChild(sourceTabs);

        var pasteArea = el('textarea', 'data-textarea');
        pasteArea.rows = 7;
        pasteArea.style.width = '100%';
        pasteArea.placeholder = 'id,name,price\n1,蘋果,30\n2,香蕉,15';
        pasteArea.style.fontFamily = 'var(--font-mono, monospace)';
        api.body.appendChild(pasteArea);

        var vfsField = el('div', 'data-field');
        vfsField.style.display = 'none';
        vfsField.appendChild(el('label', '', 'CSV 路徑'));
        var vfsInput = el('input', 'data-input');
        vfsInput.value = '~/Documents/data.csv';
        vfsField.appendChild(vfsInput);
        vfsField.appendChild(btn('讀取', '', '', function () {
          try {
            pasteArea.value = fsRead(vfsInput.value.trim());
            updatePreview();
            log('info', '已讀取 ' + vfsInput.value.trim());
          } catch (err) {
            log('err', '讀取 CSV 失敗：' + err.message);
          }
        }));
        api.body.appendChild(vfsField);

        var fileField = el('div', 'data-field');
        fileField.style.display = 'none';
        fileField.appendChild(el('label', '', '選擇檔案'));
        var fileInput = el('input', 'data-input');
        fileInput.type = 'file';
        fileInput.accept = '.csv,text/csv,text/plain';
        fileInput.addEventListener('change', function () {
          var file = fileInput.files && fileInput.files[0];
          if (!file) return;
          var reader = new FileReader();
          reader.onload = function () {
            pasteArea.value = str(reader.result);
            updatePreview();
            log('info', '已讀取本機檔案 ' + file.name);
          };
          reader.onerror = function () { log('err', '讀取本機檔案失敗'); };
          reader.readAsText(file);
        });
        fileField.appendChild(fileInput);
        api.body.appendChild(fileField);

        function setSource(which) {
          pasteBtn.classList.toggle('data-on', which === 'paste');
          vfsBtn.classList.toggle('data-on', which === 'vfs');
          fileBtn.classList.toggle('data-on', which === 'file');
          pasteArea.style.display = which === 'file' ? 'none' : '';
          vfsField.style.display = which === 'vfs' ? '' : 'none';
          fileField.style.display = which === 'file' ? '' : 'none';
        }

        var targetField = el('div', 'data-field');
        targetField.appendChild(el('label', '', '目標資料表'));
        var targetInput = el('input', 'data-input');
        targetInput.value = 'imported';
        targetField.appendChild(targetInput);
        var headerLabel = el('label', 'data-check');
        var headerBox = el('input');
        headerBox.type = 'checkbox';
        headerBox.checked = true;
        headerLabel.appendChild(headerBox);
        headerLabel.appendChild(el('span', '', '第一列是標題'));
        targetField.appendChild(headerLabel);
        var dropLabel = el('label', 'data-check');
        var dropBox = el('input');
        dropBox.type = 'checkbox';
        dropLabel.appendChild(dropBox);
        dropLabel.appendChild(el('span', '', '同名先刪除重建'));
        targetField.appendChild(dropLabel);
        api.body.appendChild(targetField);

        var previewHost = el('div');
        api.body.appendChild(previewHost);

        function parsed() {
          return parseCSV(pasteArea.value);
        }
        function updatePreview() {
          clear(previewHost);
          var rows = parsed();
          if (rows.length === 0) {
            previewHost.appendChild(el('p', 'data-hint',
              '貼上 CSV 後會在此預覽欄位與型別推測。'));
            return;
          }
          var built = csvToStatements(trim(targetInput.value) || 'imported',
            rows, { hasHeader: headerBox.checked });
          previewHost.appendChild(el('p', 'data-hint',
            '共 ' + fmtInt(built.rowCount) + ' 列資料、' +
            built.columns.length + ' 欄；型別推測：' +
            built.columns.map(function (c) {
              return c.name + ' ' + c.type;
            }).join('、')));
          var grid = el('div', 'data-grid-wrap');
          grid.style.maxHeight = '190px';
          grid.style.border = '1px solid var(--border)';
          grid.style.borderRadius = '8px';
          var table = el('table', 'data-table');
          var thead = el('thead');
          var hrow = el('tr');
          built.columns.forEach(function (c) {
            var th = el('th', '', c.name);
            th.appendChild(el('span', 'data-th-type', c.type));
            hrow.appendChild(th);
          });
          thead.appendChild(hrow);
          table.appendChild(thead);
          var tbody = el('tbody');
          var dataRows = headerBox.checked ? rows.slice(1) : rows;
          dataRows.slice(0, 8).forEach(function (r) {
            var tr = el('tr');
            built.columns.forEach(function (_, idx) {
              tr.appendChild(el('td', '', r[idx] === undefined ? '' : r[idx]));
            });
            tbody.appendChild(tr);
          });
          table.appendChild(tbody);
          grid.appendChild(table);
          previewHost.appendChild(grid);
          if (dataRows.length > 8) {
            previewHost.appendChild(el('p', 'data-hint',
              '… 僅預覽前 8 列，其餘 ' + fmtInt(dataRows.length - 8) + ' 列會一併匯入。'));
          }
        }
        pasteArea.addEventListener('input', updatePreview);
        targetInput.addEventListener('input', updatePreview);
        headerBox.addEventListener('change', updatePreview);
        updatePreview();

        api.addButton('取消', '', function (close) { close(); });
        api.addButton('產生 SQL 到編輯器', '', function (close) {
          var rows = parsed();
          if (rows.length === 0) { log('warn', '沒有 CSV 內容'); return; }
          var built = csvToStatements(trim(targetInput.value) || 'imported',
            rows, { hasHeader: headerBox.checked, ifNotExists: !dropBox.checked });
          var sql = (dropBox.checked
            ? 'DROP TABLE IF EXISTS ' +
              quoteIdent(trim(targetInput.value) || 'imported') + ';\n'
            : '') + built.ddl + '\n' + built.inserts.join('\n');
          close();
          setEditorText(sql, true);
          setView('query');
        });
        api.addButton('直接匯入', 'data-btn-primary', function (close) {
          var tableName = trim(targetInput.value);
          if (!isValidIdent(tableName)) {
            log('err', '目標資料表名稱不合法');
            return;
          }
          var rows = parsed();
          if (rows.length === 0) { log('warn', '沒有 CSV 內容'); return; }
          var exists = !!findTable(tableName);
          if (exists && !dropBox.checked) {
            log('err', '資料表「' + tableName +
              '」已存在，請改名或勾選「同名先刪除重建」');
            return;
          }
          var built = csvToStatements(tableName, rows,
            { hasHeader: headerBox.checked });
          var stmts = [];
          if (exists && dropBox.checked) {
            stmts.push('DROP TABLE IF EXISTS ' + quoteIdent(tableName) + ';');
          }
          stmts.push(built.ddl);
          built.inserts.forEach(function (s) { stmts.push(s); });
          close();
          var outcome = runStatements(stmts, { source: 'import-csv' });
          if (outcome && outcome.ok) {
            log('ok', '✓ 已匯入 ' + fmtInt(built.rowCount) +
              ' 列到「' + tableName + '」');
            notify('SQL 資料庫', 'CSV 已匯入「' + tableName + '」');
            previewTable(tableName);
          }
        });
      }, { wide: true });
    }

    /* ---------- 統計 / 說明 / 其他 ---------- */
    function showStatsDialog() {
      refreshSchema(false);
      var st = S.stats || normalizeStats(null, S.tables, S.indexes);
      openModal('📊 資料庫統計 — ' + S.dbName, function (api) {
        var grid = el('div', 'data-stat-grid');
        [
          [fmtInt(st.tables), '資料表'],
          [fmtInt(st.views), '檢視表'],
          [fmtInt(st.indexes), '索引'],
          [st.rows === null ? '—' : fmtInt(st.rows), '總列數'],
          [st.bytes === null || st.bytes === undefined ? '—' : fmtBytes(st.bytes),
            '估計大小'],
          [fmtInt(S.history.length), '歷史查詢']
        ].forEach(function (pair) {
          var card = el('div', 'data-stat-card');
          card.appendChild(el('div', 'data-stat-num', pair[0]));
          card.appendChild(el('div', 'data-stat-label', pair[1]));
          grid.appendChild(card);
        });
        api.body.appendChild(grid);
        if (S.tables.length > 0) {
          var wrap = el('div', 'data-grid-wrap');
          wrap.style.maxHeight = '280px';
          wrap.style.border = '1px solid var(--border)';
          wrap.style.borderRadius = '8px';
          var table = el('table', 'data-table');
          var thead = el('thead');
          var hrow = el('tr');
          ['名稱', '類型', '欄位數', '列數'].forEach(function (h) {
            hrow.appendChild(el('th', '', h));
          });
          thead.appendChild(hrow);
          table.appendChild(thead);
          var tbody = el('tbody');
          S.tables.forEach(function (t) {
            var row = el('tr');
            row.appendChild(el('td', '', t.name));
            row.appendChild(el('td', '', t.type === 'view' ? '檢視表' : '資料表'));
            row.appendChild(el('td', 'data-cell-num', String(t.columns.length)));
            row.appendChild(el('td', 'data-cell-num',
              t.rowCount === null || t.rowCount === undefined
                ? '—' : fmtInt(t.rowCount)));
            tbody.appendChild(row);
          });
          table.appendChild(tbody);
          wrap.appendChild(table);
          api.body.appendChild(wrap);
        }
        api.body.appendChild(el('p', 'data-hint',
          '儲存路徑：' + (S.dbPath || '（尚未儲存到檔案）') +
          (S.dirty ? '；有未儲存變更' : '')));
        api.addButton('關閉', 'data-btn-primary', function (close) { close(); });
      }, { wide: true });
    }

    function exportSchemaDdl() {
      if (S.tables.length === 0) {
        log('warn', '尚無資料表可匯出');
        return;
      }
      var parts = ['-- ' + S.dbName + ' 結構匯出（' + fmtDateTime(Date.now()) + '）'];
      S.tables.forEach(function (t) {
        if (t.sql) parts.push(t.sql.replace(/;?\s*$/, ';'));
        else if (t.type === 'table' && t.columns.length > 0) {
          parts.push(buildCreateTableDDL(t.name, t.columns, true));
        } else {
          parts.push('-- ' + t.type + ' ' + t.name + '（定義不可得）');
        }
      });
      S.indexes.forEach(function (ix) {
        if (ix.table && ix.columns.length > 0) {
          parts.push('CREATE ' + (ix.unique ? 'UNIQUE ' : '') + 'INDEX ' +
            quoteIdent(ix.name) + ' ON ' + quoteIdent(ix.table) + ' (' +
            ix.columns.map(quoteIdent).join(', ') + ');');
        }
      });
      var text = parts.join('\n\n') + '\n';
      promptDialog('匯出全部結構 (DDL)', '路徑', '~/Documents/schema.sql',
        '包含 ' + S.tables.length + ' 個物件、' + S.indexes.length + ' 個索引。',
        function (path) {
          try {
            fsWrite(path, text);
            log('ok', '結構 DDL 已儲存到 ' + path);
          } catch (err) {
            log('err', '匯出失敗：' + err.message);
          }
        });
    }

    function truncateAllDialog() {
      var tables = S.tables.filter(function (t) { return t.type === 'table'; });
      if (tables.length === 0) {
        log('warn', '沒有資料表可清空');
        return;
      }
      confirmDialog('清空全部資料表',
        '確定要 DELETE 全部 ' + tables.length +
        ' 張資料表的資料嗎？結構會保留，此操作無法復原。',
        '全部清空', true, function () {
          runStatements(tables.map(function (t) {
            return 'DELETE FROM ' + quoteIdent(t.name) + ';';
          }), { source: 'truncate-all' });
        });
    }

    function shortcutsDialog() {
      openModal('⌨️ 鍵盤快捷鍵', function (api) {
        var table = el('table', 'data-shortcut-table');
        SHORTCUTS.forEach(function (pair) {
          var row = el('tr');
          var keyCell = el('td');
          pair[0].split(' / ').forEach(function (part, idx) {
            if (idx > 0) keyCell.appendChild(document.createTextNode(' / '));
            keyCell.appendChild(el('span', 'data-kbd', part));
          });
          row.appendChild(keyCell);
          row.appendChild(el('td', '', pair[1]));
          table.appendChild(row);
        });
        api.body.appendChild(table);
        api.addButton('關閉', 'data-btn-primary', function (close) { close(); });
      });
    }

    function aboutDialog() {
      var deps = depsStatus();
      openModal('ℹ️ 關於 SQL 資料庫', function (api) {
        api.body.appendChild(el('p', '',
          'WhiskyBoss Everything 內建的 SQL 資料庫管理介面：結構瀏覽、' +
          'ER 關係圖、查詢編輯器（語法高亮 / 自動完成 / 歷史）、' +
          '結果編輯、執行計畫、CSV 匯入匯出，以及虛擬檔案系統存讀。'));
        var list = el('div', 'data-code',
          'SQL 引擎 (KOS.data.sql)：' + (deps.hasCreate ? '已載入' : '未載入') + '\n' +
          '語法高亮 (sqlLexer)：' + (deps.lexer ? '已載入' : '未載入（使用備援高亮）') + '\n' +
          '函數說明 (sqlFunctions)：' + (deps.functions ? '已載入' : '未載入') + '\n' +
          '虛擬檔案系統：' + (fsAvailable() ? '已就緒' : '未就緒'));
        api.body.appendChild(list);
        api.body.appendChild(el('p', 'data-hint',
          '示範資料庫內容為示意資料，僅供練習查詢。'));
        api.addButton('關閉', 'data-btn-primary', function (close) { close(); });
      });
    }

    /* ---------- 初始化 ---------- */
    function initDatabase() {
      var deps = depsStatus();
      if (!deps.hasCreate) {
        S.db = null;
        S.tables = [];
        S.indexes = [];
        S.stats = normalizeStats(null, [], []);
        renderTree();
        renderStatus();
        showBanner('err',
          'SQL 引擎模組（KOS.data.sql）尚未載入，本應用暫時無法建立資料庫。' +
          '編輯器與歷史紀錄仍可使用；引擎載入後按「重新檢查」。',
          [{ label: '重新檢查', action: function () { initDatabase(); } }]);
        log('err', 'SQL 引擎模組尚未載入（KOS.data.sql.createDB 不存在）');
        return false;
      }
      clear(bannerHost);
      if (args.path) {
        try {
          openPath(args.path);
          if (S.db) return true;
        } catch (err) {
          log('warn', '開啟 ' + args.path + ' 失敗：' + err.message);
        }
        if (!S.db && createFreshDb('未命名資料庫')) {
          refreshSchema(false);
          renderStatus();
          return true;
        }
        return !!S.db;
      }
      if (restoreLastDb()) {
        if (S.tables.length > 0) {
          var first = S.tables.filter(function (t) {
            return t.type === 'table';
          })[0];
          if (first) previewTable(first.name);
        }
        return true;
      }
      if (createFreshDb('未命名資料庫')) {
        refreshSchema(false);
        renderStatus();
        log('info', '提示：按「🧪 示範資料庫」可載入示意資料練習查詢，' +
          '或按「➕ 資料表」建立第一張表。');
        return true;
      }
      return false;
    }

    setFontSize(S.fontSize);
    setBottomTab('result');
    clearResults('執行查詢後，結果會顯示在這裡');
    renderPlan();
    var draft = storageGet('data-sql-draft', '');
    if (typeof draft === 'string' && draft.trim() !== '' && !args.path) {
      ta.value = draft;
    } else if (!args.path) {
      ta.value = '-- 歡迎使用 SQL 資料庫\n' +
        '-- 按上方「🧪 示範資料庫」載入示意資料後，試試：\n' +
        '-- SELECT * FROM ... LIMIT 100;\n';
    }
    renderHighlight();
    syncEditorScroll();
    initDatabase();
    renderHighlight();
    updateCursorStatus();
    setTimeout(function () { ta.focus(); }, 60);

    if (win.onClose) {
      win.onClose(function () {
        persistLastDb();
        storageSet('data-sql-draft', ta.value);
        storageSet('data-sql-history', S.history);
        S.destroyed = true;
        closeMenu();
        return true;
      });
    }
    if (win.onResize) {
      win.onResize(function () { syncEditorScroll(); });
    }
    root.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        closeMenu();
        hideAutocomplete();
      }
    });

    return {
      getDb: function () { return S.db; },
      run: function (sql) {
        return runStatements(splitStatements(sql), { source: 'api' });
      },
      refresh: function () { refreshSchema(true); }
    };
  }

  KOS.registerApp({
    id: 'data-sql',
    name: 'SQL 資料庫',
    icon: '🗄️',
    category: '開發',
    width: 1080,
    height: 700,
    open: function (args, win) {
      return openSqlApp(args || {}, win);
    }
  });
})();
