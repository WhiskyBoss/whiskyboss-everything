var KOS = globalThis.KOS || (globalThis.KOS = {});
/*
 * WhiskyBoss OS — 檔案總管 (Files), built on KOS.fs.
 * Multi-instance safe: all per-window state lives in the open() closure;
 * only the clipboard (KOS._clipboard) is shared, on purpose, so
 * copy/cut/paste works between windows. No dependencies, no modules.
 * Safe to load in Node without a DOM (registration is guarded below).
 */
(function () { 'use strict';
  const HOME = '/home/user';
  const CAPACITY_BYTES = 64 * 1024 * 1024; // 示意容量，僅供儲存空間條顯示
  const SEARCH_RESULT_LIMIT = 500;
  const SEARCH_VISIT_LIMIT = 5000;
  const SIDEBAR_PLACES = [ { label: '家目錄', icon: '🏠', path: HOME },
    { label: '文件', icon: '📄', path: HOME + '/Documents' }, { label: '程式', icon: '🐋', path: HOME + '/Programs' },
    { label: '試算表', icon: '📊', path: HOME + '/Sheets' }, { label: '城市', icon: '🏙️', path: HOME + '/Cities' },
    { label: '圖片', icon: '🖼️', path: HOME + '/Pictures' }, { label: '音樂', icon: '🎵', path: HOME + '/Music' },
    { label: '系統', icon: '⚙️', path: '/system' }
  ];
  const EXT_ICONS = { kv: '🐋', sheet: '📊', city: '🏙️', txt: '📄', md: '📄', json: '🧾',
    png: '🖼️', jpg: '🖼️', jpeg: '🖼️', gif: '🖼️', webp: '🖼️', svg: '🖼️', mp3: '🎵', wav: '🎵', ogg: '🎵', mp4: '🎬', mov: '🎬', pdf: '📕',
    zip: '📦', tar: '📦', gz: '📦', html: '🌐', js: '💻', css: '🎨'
  };
  const EXT_LABELS = { kv: 'WhiskyBoss 程式', sheet: '試算表', city: '城市檔案', txt: '文字檔案',
    md: 'Markdown 文件', json: 'JSON 檔案', png: 'PNG 圖片', jpg: 'JPEG 圖片', jpeg: 'JPEG 圖片', gif: 'GIF 圖片', webp: 'WebP 圖片', svg: 'SVG 圖片',
    mp3: 'MP3 音訊', wav: 'WAV 音訊', ogg: 'OGG 音訊', mp4: 'MP4 影片', mov: 'MOV 影片', pdf: 'PDF 文件', zip: 'ZIP 壓縮檔', html: '網頁',
    js: 'JavaScript', css: 'CSS 樣式表'
  };
  /* ---------- pure helpers (no DOM) ---------- */
  const isDirType = (t) => t === 'dir' || t === 'directory' || t === 'folder';
  const extOf = (name) => { const dot = String(name || '').lastIndexOf('.');
    return dot <= 0 ? '' : String(name).slice(dot + 1).toLowerCase();
  };
  const iconFor = (item) => item.isDir ? '📁' : (EXT_ICONS[extOf(item.name)] || '📦');
  const typeLabel = (item) => { if (item.isDir) return '資料夾';
    const ext = extOf(item.name);
    return EXT_LABELS[ext] || (ext ? ext.toUpperCase() + ' 檔案' : '檔案');
  };
  const fmtSize = (bytes) => { const n = Number(bytes);
    if (!isFinite(n) || n < 0) return '—';
    if (n < 1024) return n + ' B';
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = n, i = -1;
    while (value >= 1024 && i < units.length - 1) { value /= 1024; i++; }
    let text = value >= 100 ? value.toFixed(0) : value.toFixed(1);
    if (text.slice(-2) === '.0') text = text.slice(0, -2);
    return text + ' ' + units[i];
  };
  const fmtDate = (ts) => { if (ts === null || ts === undefined || ts === '') return '—';
    let n = typeof ts === 'number' ? ts : Number(ts);
    let date;
    if (isFinite(n) && String(ts).trim() !== '') { if (n > 0 && n < 1e11) n *= 1000; // 秒 → 毫秒
      date = new Date(n);
    } else date = new Date(ts);
    if (isNaN(date.getTime())) return '—';
    const pad = (v) => (v < 10 ? '0' : '') + v;
    return date.getFullYear() + '/' + pad(date.getMonth() + 1) + '/' + pad(date.getDate()) +
      ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  };
  const joinPath = (dir, name) =>
    (!dir || dir === '/') ? '/' + name : dir.replace(/\/+$/, '') + '/' + name;
  const dirnamePath = (path) => { const p = String(path || '/').replace(/\/+$/, '');
    const idx = p.lastIndexOf('/');
    return idx <= 0 ? '/' : p.slice(0, idx);
  };
  const basenamePath = (path) => { const p = String(path || '').replace(/\/+$/, '');
    if (!p) return '/';
    const idx = p.lastIndexOf('/');
    return idx >= 0 ? p.slice(idx + 1) : p;
  };
  /* Expand ~, resolve relative paths against base, collapse "." / "..". */
  const normalizePath = (input, base) => { let p = typeof input === 'string' ? input.trim() : '';
    if (!p) return base || HOME;
    if (p === '~') p = HOME;
    else if (p.indexOf('~/') === 0) p = HOME + p.slice(1);
    if (p.charAt(0) !== '/') { let resolved = null;
      try { if (KOS.fs && typeof KOS.fs.resolve === 'function') { resolved = KOS.fs.resolve(p, base || HOME);
        }
      } catch (e) { resolved = null; }
      p = (typeof resolved === 'string' && resolved.charAt(0) === '/') ? resolved : joinPath(base || HOME, p);
    }
    const segments = [];
    p.split('/').forEach((seg) => { if (!seg || seg === '.') return;
      if (seg === '..') segments.pop(); else segments.push(seg);
    });
    return '/' + segments.join('/');
  };
  const storageGet = (key, fallback) => { try { if (KOS.storage && typeof KOS.storage.get === 'function') { const value = KOS.storage.get(key);
        if (value !== null && value !== undefined) return value;
      }
    } catch (e) { /* storage unavailable */ }
    return fallback;
  };
  const storageSet = (key, value) => { try { if (KOS.storage && typeof KOS.storage.set === 'function') KOS.storage.set(key, value);
    } catch (e) { /* non-fatal */ }
  };
  const errorMessage = (err) =>
    !err ? '發生未知錯誤' : (err.message ? String(err.message) : String(err));
  /* ---------- shared stylesheet (injected once, kos- prefixed) ---------- */
  function ensureStyle() { if (typeof document === 'undefined' || document.getElementById('kos-files-style')) return;
    const style = document.createElement('style');
    style.id = 'kos-files-style';
    style.textContent = [
      '.kos-files-root{position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;box-sizing:border-box;outline:none;font-size:14px;font-family:-apple-system,"Segoe UI","Microsoft JhengHei","PingFang TC",sans-serif;background:var(--kos-bg,#f5f5f7);color:var(--kos-text,#1d1d1f)}',
      '.kos-files-toolbar{display:flex;align-items:center;gap:6px;padding:8px 10px 4px;flex:none}',
      '.kos-files-toolbar2{display:flex;align-items:center;gap:6px;padding:4px 10px 8px;flex:none;flex-wrap:wrap;border-bottom:1px solid var(--kos-border,rgba(0,0,0,.12))}',
      '.kos-files-btn{appearance:none;border:1px solid var(--kos-border,rgba(0,0,0,.16));background:var(--kos-surface,#fff);color:var(--kos-text,#1d1d1f);border-radius:7px;padding:4px 10px;font-size:13px;line-height:1.35;cursor:pointer;white-space:nowrap;font-family:inherit}',
      '.kos-files-btn:hover:not(:disabled){background:var(--kos-hover,rgba(10,132,255,.12))}', '.kos-files-btn:disabled{opacity:.38;cursor:default}',
      '.kos-files-btn-active{background:#0a84ff!important;color:#fff!important;border-color:#0a84ff!important}',
      '.kos-files-btn-plain{border:none;background:transparent;padding:2px 5px;flex:none}',
      '.kos-files-input{border:1px solid var(--kos-border,rgba(0,0,0,.2));border-radius:7px;padding:5px 9px;font-size:13px;font-family:inherit;background:var(--kos-surface,#fff);color:var(--kos-text,#1d1d1f);box-sizing:border-box}',
      '.kos-files-input:focus{outline:2px solid rgba(10,132,255,.55)}',
      '.kos-files-pathwrap{position:relative;flex:1 1 auto;min-width:80px;display:flex;align-items:center;border:1px solid var(--kos-border,rgba(0,0,0,.18));border-radius:8px;background:var(--kos-surface,#fff);padding:2px 4px;box-sizing:border-box}',
      '.kos-files-breadcrumb{display:flex;align-items:center;flex:1 1 auto;min-width:0;overflow-x:auto;overflow-y:hidden;white-space:nowrap;scrollbar-width:none}',
      '.kos-files-crumb{appearance:none;border:none;background:transparent;cursor:pointer;color:var(--kos-text,#1d1d1f);font-size:13px;font-family:inherit;padding:3px 6px;border-radius:6px;white-space:nowrap}',
      '.kos-files-crumb:hover{background:var(--kos-hover,rgba(10,132,255,.14))}',
      '.kos-files-pathinput{display:none;flex:1 1 auto;min-width:0;border:none;outline:none;background:transparent;font-size:13px;font-family:inherit;color:var(--kos-text,#1d1d1f);padding:3px 6px}',
      '.kos-files-search{flex:none;width:190px;max-width:38%}',
      '.kos-files-banner{display:none;align-items:center;gap:8px;padding:7px 12px;flex:none;font-size:13px;background:rgba(215,0,21,.1);color:#b00012;border-bottom:1px solid rgba(215,0,21,.25)}',
      '.kos-files-mainrow{display:flex;flex:1 1 auto;min-height:0}',
      '.kos-files-sidebar{flex:none;width:172px;display:flex;flex-direction:column;gap:2px;padding:10px 8px;box-sizing:border-box;overflow-y:auto;border-right:1px solid var(--kos-border,rgba(0,0,0,.12));background:var(--kos-sidebar,rgba(0,0,0,.03))}',
      '.kos-files-sidehead{font-size:11px;font-weight:700;letter-spacing:.06em;padding:2px 10px 6px;color:var(--kos-muted,#6e6e73)}',
      '.kos-files-side{display:flex;align-items:center;gap:8px;width:100%;text-align:left;appearance:none;border:none;background:transparent;cursor:pointer;font-family:inherit;color:var(--kos-text,#1d1d1f);font-size:13px;padding:6px 10px;border-radius:7px;box-sizing:border-box}',
      '.kos-files-side:hover{background:var(--kos-hover,rgba(10,132,255,.12))}',
      '.kos-files-side-active{background:rgba(10,132,255,.2);font-weight:600}', '.kos-files-side-missing{opacity:.45}',
      '.kos-files-side-icon{flex:none;width:22px;text-align:center}',
      '.kos-files-ellipsis{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}', '.kos-files-spacer{flex:1 1 auto}',
      '.kos-files-storage{padding:8px 10px 2px}',
      '.kos-files-barouter{height:7px;border-radius:4px;overflow:hidden;background:var(--kos-hover,rgba(0,0,0,.1))}',
      '.kos-files-barinner{height:100%;border-radius:4px;background:#0a84ff}',
      '.kos-files-storagetext{font-size:11px;line-height:1.5;margin-top:5px;color:var(--kos-muted,#6e6e73)}',
      '.kos-files-main{position:relative;flex:1 1 auto;min-width:0;overflow:auto;padding:12px;box-sizing:border-box}',
      '.kos-files-status{display:flex;align-items:center;gap:12px;padding:5px 12px;flex:none;font-size:12px;color:var(--kos-muted,#6e6e73);border-top:1px solid var(--kos-border,rgba(0,0,0,.12))}',
      '.kos-files-status-right{flex:1 1 auto;min-width:0;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.kos-files-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:6px;align-content:start}',
      '.kos-files-item{cursor:default;user-select:none;-webkit-user-select:none;border-radius:9px}',
      '.kos-files-item:hover{background:var(--kos-hover,rgba(10,132,255,.1))}',
      '.kos-files-selected{background:rgba(10,132,255,.24)!important;box-shadow:inset 0 0 0 1.5px #0a84ff}',
      '.kos-files-card{display:flex;flex-direction:column;align-items:center;gap:3px;padding:12px 6px 9px;text-align:center;box-sizing:border-box}',
      '.kos-files-card-icon{font-size:40px;line-height:1.15}',
      '.kos-files-card-name{font-size:12.5px;line-height:1.35;word-break:break-all;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;max-width:100%}',
      '.kos-files-muted{color:var(--kos-muted,#6e6e73)}', '.kos-files-card-sub{font-size:11px;color:var(--kos-muted,#6e6e73)}',
      '.kos-files-row{display:flex;align-items:center;gap:10px;padding:6px 10px;font-size:13px;box-sizing:border-box}',
      '.kos-files-row-icon{flex:none;width:26px;text-align:center;font-size:19px}',
      '.kos-files-row-name{flex:2 1 160px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.kos-files-row-path{flex:3 1 180px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--kos-muted,#6e6e73);font-size:12px}',
      '.kos-files-cell-size{flex:none;width:84px;text-align:right;color:var(--kos-muted,#6e6e73)}',
      '.kos-files-cell-type{flex:none;width:104px;color:var(--kos-muted,#6e6e73);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.kos-files-cell-date{flex:none;width:128px;color:var(--kos-muted,#6e6e73);white-space:nowrap}',
      '.kos-files-headrow{display:flex;align-items:center;gap:10px;padding:4px 10px 7px;font-size:12px;font-weight:700;color:var(--kos-muted,#6e6e73);border-bottom:1px solid var(--kos-border,rgba(0,0,0,.12));margin-bottom:4px}',
      '.kos-files-head{cursor:pointer;user-select:none;-webkit-user-select:none}', '.kos-files-head:hover{color:#0a84ff}',
      '.kos-files-empty{display:flex;flex-direction:column;align-items:center;gap:8px;padding:56px 20px;text-align:center;color:var(--kos-muted,#6e6e73)}',
      '.kos-files-empty-icon{font-size:52px;line-height:1}', '.kos-files-empty-title{font-size:15px;font-weight:600;color:var(--kos-text,#1d1d1f)}',
      '.kos-files-menu{position:absolute;z-index:70;min-width:210px;padding:5px;border-radius:10px;background:var(--kos-surface,#fff);color:var(--kos-text,#1d1d1f);border:1px solid var(--kos-border,rgba(0,0,0,.18));box-shadow:0 10px 32px rgba(0,0,0,.28);box-sizing:border-box}',
      '.kos-files-menu-item{display:flex;align-items:center;gap:9px;width:100%;text-align:left;appearance:none;border:none;background:transparent;cursor:pointer;font-family:inherit;color:var(--kos-text,#1d1d1f);font-size:13px;padding:6px 12px;box-sizing:border-box;border-radius:6px}',
      '.kos-files-menu-item:hover:not(:disabled){background:#0a84ff;color:#fff}', '.kos-files-menu-item:disabled{opacity:.38;cursor:default}',
      '.kos-files-menu-danger{color:#d70015}', '.kos-files-menu-danger:hover:not(:disabled){background:#d70015;color:#fff}',
      '.kos-files-menu-sep{height:1px;margin:5px 8px;background:var(--kos-border,rgba(0,0,0,.14))}',
      '.kos-files-overlay{position:absolute;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.38);padding:16px;box-sizing:border-box}',
      '.kos-files-dialog{width:min(440px,100%);max-height:100%;overflow:auto;border-radius:14px;padding:18px;box-sizing:border-box;background:var(--kos-surface,#fff);color:var(--kos-text,#1d1d1f);box-shadow:0 18px 48px rgba(0,0,0,.35)}',
      '.kos-files-dialog-title{font-size:16px;font-weight:700;margin-bottom:10px;word-break:break-all}',
      '.kos-files-dialog-msg{font-size:13px;line-height:1.55;white-space:pre-wrap;word-break:break-word;margin-bottom:12px;color:var(--kos-muted,#48484a)}',
      '.kos-files-dialog-input{width:100%;margin-bottom:6px}', '.kos-files-dialog-err{display:none;font-size:12px;color:#d70015;margin:4px 0 8px}',
      '.kos-files-btnrow{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}',
      '.kos-files-props{display:flex;flex-direction:column;gap:7px;font-size:13px}', '.kos-files-proprow{display:flex;gap:12px}',
      '.kos-files-propkey{flex:none;width:76px;color:var(--kos-muted,#6e6e73);text-align:right}',
      '.kos-files-propval{flex:1 1 auto;min-width:0;word-break:break-all}'
    ].join('');
    (document.head || document.documentElement).appendChild(style);
  }
  /* el(tag, className, text) — text always via textContent (no HTML injection). */
  const el = (tag, className, text) => { const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  };
  const on = (node, event, fn) => node.addEventListener(event, fn);
  /* ============================ app ============================ */
  function openFiles(args, win) { ensureStyle();
    const fs = KOS.fs;
    const body = win && win.body;
    if (!body) return;
    /* ---- per-instance state ---- */
    let destroyed = false;
    let cwd = HOME;
    let history = [];
    let historyIndex = -1;
    let items = [];          // enriched + sorted items in cwd
    let searchResults = [];
    let searchMode = false;
    let searchQuery = '';
    let selection = new Set(); // selected paths
    let anchorIndex = null;    // shift-range anchor (index into displayed list)
    let focusIndex = null;     // keyboard-focused index
    let itemEls = {};          // path -> rendered element
    let view = storageGet('files.view', 'grid') === 'list' ? 'list' : 'grid';
    let sortKey = storageGet('files.sortKey', 'name');
    if (['name', 'size', 'mtime'].indexOf(sortKey) < 0) sortKey = 'name';
    let sortAsc = storageGet('files.sortAsc', true) !== false;
    let typeAheadBuffer = '';
    let typeAheadTimer = null, searchTimer = null, watchTimer = null, bannerTimer = null;
    let unwatch = null;
    let pendingBanner = null;
    /* ---- guarded fs wrappers ---- */
    const fsExists = (path) => { try { return !!(fs && fs.exists(path)); } catch (e) { return false; } };
    const fsStat = (path) => { try { return fs ? fs.stat(path) : null; } catch (e) { return null; } };
    const fsIsDir = (path) => { const st = fsStat(path); return !!st && isDirType(st.type); };
    const fsDu = (path) => { try { const n = fs && typeof fs.du === 'function' ? Number(fs.du(path)) : NaN;
        return isFinite(n) && n >= 0 ? n : null;
      } catch (e) { return null; }
    };
    const enrich = (raw, dirPath) => { const name = String(raw && raw.name !== undefined ? raw.name : '');
      return { name, path: joinPath(dirPath, name), dir: dirPath,
        isDir: isDirType(raw && raw.type), type: raw && raw.type, size: raw && typeof raw.size === 'number' ? raw.size : null,
        mtime: raw ? raw.mtime : null
      };
    };
    const sortItems = (list) => { const dirSign = sortAsc ? 1 : -1;
      return list.slice().sort((a, b) => { if (a.isDir !== b.isDir) return a.isDir ? -1 : 1; // 資料夾永遠在前
        let cmp = 0;
        if (sortKey === 'size') cmp = (a.size || 0) - (b.size || 0);
        else if (sortKey === 'mtime') cmp = (Number(a.mtime) || 0) - (Number(b.mtime) || 0);
        if (cmp === 0) { cmp = a.name.localeCompare(b.name, 'zh-Hant', { numeric: true });
          return sortKey === 'name' ? cmp * dirSign : cmp;
        }
        return cmp * dirSign;
      });
    };
    const displayed = () => searchMode ? searchResults : items;
    /* ---- layout skeleton ---- */
    const root = el('div', 'kos-files-root');
    root.tabIndex = 0;
    body.appendChild(root);
    if (!fs) { const msg = el('div', 'kos-files-empty', '⚠️ 檔案系統（KOS.fs）尚未就緒，無法開啟檔案總管。');
      root.appendChild(msg);
      return;
    }
    const makeBtn = (label, title, onClick, className) => { const btn = el('button', className || 'kos-files-btn', label);
      btn.type = 'button';
      if (title) btn.title = title;
      on(btn, 'click', (e) => { e.stopPropagation(); onClick(e); });
      return btn;
    };
    const toolbar = el('div', 'kos-files-toolbar');
    root.appendChild(toolbar);
    const backBtn = makeBtn('◀', '上一頁 (Alt+← / Backspace)', () => goBack());
    const fwdBtn = makeBtn('▶', '下一頁 (Alt+→)', () => goForward());
    const upBtn = makeBtn('⬆', '上一層資料夾', () => goUp());
    toolbar.append(backBtn, fwdBtn, upBtn);
    const pathWrap = el('div', 'kos-files-pathwrap');
    toolbar.appendChild(pathWrap);
    const breadcrumb = el('div', 'kos-files-breadcrumb');
    breadcrumb.title = '點按路徑段落跳轉；點按 ✏️ 或按 Ctrl+L 直接輸入路徑';
    const pathEditBtn = makeBtn('✏️', '輸入路徑 (Ctrl+L)', () => startPathEdit(), 'kos-files-btn kos-files-btn-plain');
    const pathInput = el('input', 'kos-files-pathinput');
    pathInput.type = 'text';
    pathInput.placeholder = '輸入路徑，例如 /home/user/Documents 或 ~/Documents';
    pathInput.spellcheck = false;
    pathWrap.append(breadcrumb, pathEditBtn, pathInput);
    const searchInput = el('input', 'kos-files-input kos-files-search');
    searchInput.type = 'search';
    searchInput.placeholder = '🔍 搜尋目前資料夾…';
    searchInput.title = '遞迴搜尋目前資料夾（含子資料夾），Esc 清除';
    toolbar.appendChild(searchInput);
    const toolbar2 = el('div', 'kos-files-toolbar2');
    root.appendChild(toolbar2);
    const pasteBtn = makeBtn('📋 貼上', '貼上剪貼簿內容 (Ctrl+V)', () => pasteInto(cwd));
    const gridViewBtn = makeBtn('▦ 圖示', '圖示檢視', () => setView('grid'));
    const listViewBtn = makeBtn('☰ 清單', '清單檢視', () => setView('list'));
    const sortBtn = makeBtn('排序：名稱 ↑', '排序方式', () => { const rect = sortBtn.getBoundingClientRect();
      const rootRect = root.getBoundingClientRect();
      showSortMenu(rect.left - rootRect.left, rect.bottom - rootRect.top + 4);
    });
    toolbar2.append( makeBtn('📁 新增資料夾', '在目前資料夾新增資料夾', () => createNew('dir')),
      makeBtn('📄 新增檔案', '在目前資料夾新增檔案', () => createNew('file')), pasteBtn, el('div', 'kos-files-spacer'),
      gridViewBtn, listViewBtn, sortBtn, makeBtn('⟳', '重新整理', () => refresh())
    );
    const banner = el('div', 'kos-files-banner');
    const bannerText = el('div', 'kos-files-ellipsis');
    bannerText.style.wordBreak = 'break-word';
    bannerText.style.whiteSpace = 'normal';
    const bannerClose = makeBtn('✕', '關閉', () => hideBanner(), 'kos-files-btn kos-files-btn-plain');
    bannerClose.style.color = 'inherit';
    banner.append(bannerText, bannerClose);
    root.appendChild(banner);
    const mainRow = el('div', 'kos-files-mainrow');
    const sidebar = el('div', 'kos-files-sidebar');
    const mainEl = el('div', 'kos-files-main');
    mainRow.append(sidebar, mainEl);
    root.appendChild(mainRow);
    const statusBar = el('div', 'kos-files-status');
    const statusLeft = el('div', null, '');
    statusLeft.style.flex = 'none';
    statusLeft.style.whiteSpace = 'nowrap';
    const statusRight = el('div', 'kos-files-status-right', '');
    statusBar.append(statusLeft, statusRight);
    root.appendChild(statusBar);
    /* ---- banner / notifications ---- */
    function showBanner(message, kind) { bannerText.textContent = (kind === 'info' ? 'ℹ️ ' : '⚠️ ') + message;
      if (kind === 'info') { banner.style.background = 'rgba(10,132,255,.1)';
        banner.style.color = 'var(--kos-text,#1d1d1f)';
        banner.style.borderBottom = '1px solid rgba(10,132,255,.3)';
      } else { banner.style.background = 'rgba(215,0,21,.1)';
        banner.style.color = '#b00012';
        banner.style.borderBottom = '1px solid rgba(215,0,21,.25)';
      }
      banner.style.display = 'flex';
      if (bannerTimer) clearTimeout(bannerTimer);
      bannerTimer = setTimeout(hideBanner, 6000);
    }
    function hideBanner() { banner.style.display = 'none';
      if (bannerTimer) { clearTimeout(bannerTimer); bannerTimer = null; }
    }
    const showError = (err, prefix) =>
      showBanner((prefix ? prefix + '：' : '') + errorMessage(err), 'error');
    const notifyUser = (title, text, icon) => { try { if (typeof KOS.notify === 'function') KOS.notify(title, text, icon || '🗂️');
      } catch (e) { /* best-effort */ }
    };
    /* ---- context menu ---- */
    let menuEl = null;
    let menuOutsideHandler = null;
    function closeMenu() { if (menuEl && menuEl.parentNode) menuEl.parentNode.removeChild(menuEl);
      menuEl = null;
      if (menuOutsideHandler) { document.removeEventListener('mousedown', menuOutsideHandler, true);
        menuOutsideHandler = null;
      }
    }
    /* entries: {label, icon, hint, disabled, danger, action} | {separator:true} */
    function showMenu(x, y, entries) { closeMenu();
      const menu = el('div', 'kos-files-menu');
      entries.forEach((entry) => { if (entry.separator) { menu.appendChild(el('div', 'kos-files-menu-sep')); return; }
        const btn = el('button', 'kos-files-menu-item' + (entry.danger ? ' kos-files-menu-danger' : ''));
        btn.type = 'button';
        btn.disabled = !!entry.disabled;
        const iconSpan = el('span', null, entry.icon || '');
        iconSpan.style.cssText = 'flex:none;width:20px;text-align:center';
        const labelSpan = el('span', 'kos-files-spacer', entry.label);
        btn.append(iconSpan, labelSpan);
        if (entry.hint) { const hint = el('span', null, entry.hint);
          hint.style.cssText = 'flex:none;opacity:.55;font-size:11px';
          btn.appendChild(hint);
        }
        on(btn, 'click', (e) => { e.stopPropagation();
          closeMenu();
          if (entry.action) entry.action();
        });
        menu.appendChild(btn);
      });
      menu.style.left = Math.max(4, x) + 'px';
      menu.style.top = Math.max(4, y) + 'px';
      root.appendChild(menu);
      menuEl = menu;
      const maxX = root.clientWidth - menu.offsetWidth - 6;
      const maxY = root.clientHeight - menu.offsetHeight - 6;
      if (x > maxX) menu.style.left = Math.max(4, maxX) + 'px';
      if (y > maxY) menu.style.top = Math.max(4, maxY) + 'px';
      menuOutsideHandler = (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu();
      };
      document.addEventListener('mousedown', menuOutsideHandler, true);
    }
    const menuPosition = (event) => { const rect = root.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };
    const clipboardPaths = () => { const clip = KOS._clipboard;
      return clip && Array.isArray(clip.paths) ? clip.paths : [];
    };
    function showItemMenu(event, item) { const pos = menuPosition(event);
      const count = selection.size;
      const suffix = count > 1 ? '（' + count + ' 個）' : '';
      const entries = [ { label: '開啟', icon: item.isDir ? '📁' : '↗️', hint: 'Enter', action: () => openItem(item) }
      ];
      if (searchMode) { entries.push({ label: '前往所在資料夾', icon: '📍', action: () => locateItem(item) });
      }
      if (item.isDir) { entries.push({ label: '在終端機開啟', icon: '💻',
          disabled: typeof KOS.openApp !== 'function', action: () => openTerminal(item.path) });
      }
      entries.push({ separator: true });
      entries.push({ label: '複製' + suffix, icon: '📄', hint: 'Ctrl+C', action: copySelection });
      entries.push({ label: '剪下' + suffix, icon: '✂️', hint: 'Ctrl+X', action: cutSelection });
      if (item.isDir) { entries.push({ label: '貼上到此資料夾', icon: '📋', hint: 'Ctrl+V',
          disabled: clipboardPaths().length === 0, action: () => pasteInto(item.path) });
      }
      entries.push({ separator: true });
      entries.push({ label: '重新命名', icon: '✏️', hint: 'F2', disabled: count !== 1, action: () => renameItem(item) });
      entries.push({ label: '刪除' + suffix, icon: '🗑️', hint: 'Delete', danger: true, action: () => deleteSelection() });
      entries.push({ separator: true });
      entries.push({ label: '內容', icon: 'ℹ️', action: () => showProperties(item.path) });
      showMenu(pos.x, pos.y, entries);
    }
    function showEmptyMenu(event) { const pos = menuPosition(event);
      showMenu(pos.x, pos.y, [ { label: '新增資料夾', icon: '📁', action: () => createNew('dir') },
        { label: '新增檔案', icon: '📄', action: () => createNew('file') }, { separator: true },
        { label: '貼上', icon: '📋', hint: 'Ctrl+V', disabled: clipboardPaths().length === 0, action: () => pasteInto(cwd) },
        { label: '全部選取', icon: '☑️', hint: 'Ctrl+A', action: selectAll }, { label: '重新整理', icon: '⟳', action: () => refresh() },
        { separator: true }, { label: '在終端機開啟', icon: '💻', disabled: typeof KOS.openApp !== 'function', action: () => openTerminal(cwd) },
        { label: '內容', icon: 'ℹ️', action: () => showProperties(cwd) }
      ]);
    }
    function showSortMenu(x, y) { const mark = (key) => sortKey === key ? '✓' : '';
      const setSort = (key) => () => { if (sortKey === key) sortAsc = !sortAsc;
        else { sortKey = key; sortAsc = true; }
        storageSet('files.sortKey', sortKey);
        storageSet('files.sortAsc', sortAsc);
        refresh();
      };
      const setDir = (asc) => () => { sortAsc = asc;
        storageSet('files.sortAsc', asc);
        refresh();
      };
      showMenu(x, y, [ { label: '依名稱排序', icon: mark('name'), action: setSort('name') },
        { label: '依大小排序', icon: mark('size'), action: setSort('size') }, { label: '依修改時間排序', icon: mark('mtime'), action: setSort('mtime') },
        { separator: true }, { label: '遞增', icon: sortAsc ? '✓' : '', action: setDir(true) },
        { label: '遞減', icon: sortAsc ? '' : '✓', action: setDir(false) }
      ]);
    }
    /* ---- dialogs (own implementation, inside the window) ---- */
    let dialogClose = null;
    function closeDialog(value) { if (!dialogClose) return;
      const close = dialogClose;
      dialogClose = null;
      close(value);
    }
    /*
     * opts: {title, message, inputValue, placeholder, confirmText, cancelText, *        danger, hideCancel, bodyEl, validate(value)->error|null,
     *        selectRange:[start,end]}
     * Resolves with the input string / true on confirm, null on cancel.
     */
    function showDialog(opts) { closeDialog(null);
      return new Promise((resolve) => { const overlay = el('div', 'kos-files-overlay');
        const card = el('div', 'kos-files-dialog');
        card.appendChild(el('div', 'kos-files-dialog-title', opts.title || ''));
        if (opts.message) card.appendChild(el('div', 'kos-files-dialog-msg', opts.message));
        if (opts.bodyEl) card.appendChild(opts.bodyEl);
        let input = null;
        if (opts.inputValue !== undefined) { input = el('input', 'kos-files-input kos-files-dialog-input');
          input.type = 'text';
          input.value = opts.inputValue;
          input.placeholder = opts.placeholder || '';
          input.spellcheck = false;
          card.appendChild(input);
        }
        const errorLine = el('div', 'kos-files-dialog-err');
        card.appendChild(errorLine);
        const btnRow = el('div', 'kos-files-btnrow');
        let settled = false;
        let cancelBtn = null;
        const finish = (value) => { if (settled) return;
          settled = true;
          if (dialogClose === finish) dialogClose = null;
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          resolve(value);
        };
        dialogClose = finish;
        const confirm = () => { if (!input) { finish(true); return; }
          if (opts.validate) { const problem = opts.validate(input.value);
            if (problem) { errorLine.textContent = problem;
              errorLine.style.display = 'block';
              try { input.focus(); input.select(); } catch (e) { /* noop */ }
              return;
            }
          }
          finish(input.value);
        };
        if (!opts.hideCancel) { cancelBtn = makeBtn(opts.cancelText || '取消', '', () => finish(null));
          btnRow.appendChild(cancelBtn);
        }
        const confirmBtn = makeBtn(opts.confirmText || '確定', '', confirm, opts.danger ? 'kos-files-btn' : 'kos-files-btn kos-files-btn-active');
        if (opts.danger) { confirmBtn.style.background = '#d70015';
          confirmBtn.style.borderColor = '#d70015';
          confirmBtn.style.color = '#fff';
        }
        btnRow.appendChild(confirmBtn);
        card.appendChild(btnRow);
        overlay.appendChild(card);
        on(overlay, 'mousedown', (e) => { if (e.target === overlay) finish(null);
          e.stopPropagation();
        });
        on(overlay, 'keydown', (e) => { e.stopPropagation();
          if (e.key === 'Escape') { e.preventDefault(); finish(null); }
          else if (e.key === 'Enter' && e.target !== cancelBtn) { e.preventDefault();
            confirm();
          }
        });
        root.appendChild(overlay);
        setTimeout(() => { try { if (input) { input.focus();
              if (opts.selectRange) input.setSelectionRange(opts.selectRange[0], opts.selectRange[1]);
              else input.select();
            } else confirmBtn.focus();
          } catch (e) { /* focus is best-effort */ }
        }, 0);
      });
    }
    function validateName(name, dirPath, selfPath) { const trimmed = String(name || '').trim();
      if (!trimmed) return '名稱不能是空的。';
      if (trimmed.indexOf('/') >= 0) return '名稱不能包含「/」。';
      if (trimmed === '.' || trimmed === '..') return '「' + trimmed + '」不是有效的名稱。';
      const target = joinPath(dirPath, trimmed);
      if (target !== selfPath && fsExists(target)) { return '此位置已經有同名的項目：「' + trimmed + '」。';
      }
      return null;
    }
    function showProperties(path) { const st = fsStat(path);
      if (!st) { showBanner('找不到項目：' + path); return; }
      const isDir = isDirType(st.type);
      const name = basenamePath(path);
      const rows = [ ['名稱', name || '/'], ['路徑', path], ['類型', typeLabel({ name, isDir })]
      ];
      if (isDir) { const total = fsDu(path);
        rows.push(['大小', total === null ? '—' : fmtSize(total) + '（含子項目）']);
        let count = null;
        try { count = fs.list(path).length; } catch (e) { count = null; }
        rows.push(['包含項目', count === null ? '—' : count + ' 個項目']);
      } else { rows.push(['大小', fmtSize(typeof st.size === 'number' ? st.size : null)]);
      }
      rows.push(['建立時間', fmtDate(st.ctime)]);
      rows.push(['修改時間', fmtDate(st.mtime)]);
      const table = el('div', 'kos-files-props');
      rows.forEach((row) => { const line = el('div', 'kos-files-proprow');
        line.append(el('div', 'kos-files-propkey', row[0]), el('div', 'kos-files-propval', row[1]));
        table.appendChild(line);
      });
      showDialog({ title: (isDir ? '📁 ' : iconFor({ name, isDir: false }) + ' ') +
          (name || '/') + ' — 內容', bodyEl: table, confirmText: '關閉', hideCancel: true
      });
    }
    /* ---- rendering ---- */
    function setView(next) { if (view === next) return;
      view = next;
      storageSet('files.view', view);
      renderMain();
      updateToolbar();
    }
    function updateToolbar() { backBtn.disabled = historyIndex <= 0;
      fwdBtn.disabled = historyIndex >= history.length - 1;
      upBtn.disabled = cwd === '/';
      pasteBtn.disabled = clipboardPaths().length === 0;
      gridViewBtn.className = 'kos-files-btn' + (view === 'grid' ? ' kos-files-btn-active' : '');
      listViewBtn.className = 'kos-files-btn' + (view === 'list' ? ' kos-files-btn-active' : '');
      const names = { name: '名稱', size: '大小', mtime: '修改時間' };
      sortBtn.textContent = '排序：' + names[sortKey] + ' ' + (sortAsc ? '↑' : '↓');
    }
    function renderBreadcrumb() { breadcrumb.innerHTML = '';
      breadcrumb.title = cwd;
      const addCrumb = (label, path) => { const btn = el('button', 'kos-files-crumb', label);
        btn.type = 'button';
        btn.title = path;
        if (path === cwd) btn.style.fontWeight = '700';
        on(btn, 'click', (e) => { e.stopPropagation(); navigate(path); });
        breadcrumb.appendChild(btn);
      };
      addCrumb('🖥️ /', '/');
      let acc = '';
      cwd.split('/').filter(Boolean).forEach((seg) => { acc += '/' + seg;
        const sep = el('span', 'kos-files-muted', '›');
        sep.style.cssText = 'font-size:12px;flex:none';
        breadcrumb.appendChild(sep);
        addCrumb(seg, acc);
      });
      breadcrumb.scrollLeft = breadcrumb.scrollWidth;
    }
    function renderSidebar() { sidebar.innerHTML = '';
      sidebar.appendChild(el('div', 'kos-files-sidehead', '常用位置'));
      /* Longest matching place wins, so ~/Documents beats 家目錄. */
      let activePath = null;
      SIDEBAR_PLACES.forEach((place) => { if (cwd === place.path || cwd.indexOf(place.path + '/') === 0) {
          if (!activePath || place.path.length > activePath.length) activePath = place.path;
        }
      });
      SIDEBAR_PLACES.forEach((place) => { const exists = fsExists(place.path);
        const btn = el('button', 'kos-files-side' + (place.path === activePath ? ' kos-files-side-active' : '') +
          (exists ? '' : ' kos-files-side-missing'));
        btn.type = 'button';
        btn.title = place.path + (exists ? '' : '（不存在）');
        btn.append(el('span', 'kos-files-side-icon', place.icon), el('span', 'kos-files-ellipsis', place.label));
        on(btn, 'click', () => navigate(place.path));
        sidebar.appendChild(btn);
      });
      const spacer = el('div', 'kos-files-spacer');
      spacer.style.minHeight = '16px';
      sidebar.appendChild(spacer);
      const used = fsDu('/');
      const percent = used === null ? 0 : Math.min(100, Math.round((used / CAPACITY_BYTES) * 100));
      const storageBox = el('div', 'kos-files-storage');
      const head = el('div', 'kos-files-sidehead', '儲存空間');
      head.style.padding = '0 0 6px';
      const barOuter = el('div', 'kos-files-barouter');
      const barInner = el('div', 'kos-files-barinner');
      barInner.style.width = percent + '%';
      if (percent >= 90) barInner.style.background = '#d70015';
      barOuter.appendChild(barInner);
      storageBox.append(head, barOuter, el('div', 'kos-files-storagetext', used === null ? '無法計算用量' :
          '已使用 ' + fmtSize(used) + ' / ' + fmtSize(CAPACITY_BYTES) + '（' + percent + '%，示意容量）'));
      sidebar.appendChild(storageBox);
    }
    function attachItemEvents(node, item, index) { node.dataset.kosPath = item.path;
      on(node, 'click', (e) => { e.stopPropagation(); handleItemClick(e, item, index); });
      on(node, 'dblclick', (e) => { e.stopPropagation(); openItem(item); });
      on(node, 'contextmenu', (e) => { e.preventDefault();
        e.stopPropagation();
        if (!selection.has(item.path)) { selection = new Set([item.path]);
          anchorIndex = focusIndex = index;
          updateSelectionUI();
        }
        showItemMenu(e, item);
      });
      itemEls[item.path] = node;
    }
    function buildGridItem(item, index) { const card = el('div', 'kos-files-item kos-files-card');
      card.title = item.path;
      card.append( el('div', 'kos-files-card-icon', iconFor(item)),
        el('div', 'kos-files-card-name', item.name), el('div', 'kos-files-card-sub', item.isDir ? '資料夾' : fmtSize(item.size))
      );
      attachItemEvents(card, item, index);
      return card;
    }
    function buildListRow(item, index, showPath) { const row = el('div', 'kos-files-item kos-files-row');
      row.title = item.path;
      row.append(el('span', 'kos-files-row-icon', iconFor(item)), el('span', 'kos-files-row-name', item.name));
      if (showPath) { row.appendChild(el('span', 'kos-files-row-path', item.dir));
        row.appendChild(makeBtn('📍', '前往所在資料夾並選取', () => locateItem(item), 'kos-files-btn kos-files-btn-plain'));
      }
      row.append( el('span', 'kos-files-cell-size', item.isDir ? '—' : fmtSize(item.size)),
        el('span', 'kos-files-cell-type', typeLabel(item)), el('span', 'kos-files-cell-date', fmtDate(item.mtime))
      );
      attachItemEvents(row, item, index);
      return row;
    }
    function buildListHeader(showPath) { const head = el('div', 'kos-files-headrow');
      const headCell = (label, className, key) => { const cell = el('span', className,
          label + (key && sortKey === key ? (sortAsc ? ' ↑' : ' ↓') : ''));
        if (key) { cell.classList.add('kos-files-head');
          cell.title = '點按依此欄位排序';
          on(cell, 'click', () => { if (sortKey === key) sortAsc = !sortAsc;
            else { sortKey = key; sortAsc = true; }
            storageSet('files.sortKey', sortKey);
            storageSet('files.sortAsc', sortAsc);
            refresh();
          });
        }
        return cell;
      };
      const iconCell = el('span', null, '');
      iconCell.style.cssText = 'flex:none;width:26px';
      head.append(iconCell, headCell('名稱', 'kos-files-row-name', 'name'));
      if (showPath) { const pathHead = el('span', 'kos-files-row-path', '所在資料夾');
        const btnHead = el('span', null, '');
        btnHead.style.cssText = 'flex:none;width:32px';
        head.append(pathHead, btnHead);
      }
      head.append( headCell('大小', 'kos-files-cell-size', 'size'),
        el('span', 'kos-files-cell-type', '類型'), headCell('修改時間', 'kos-files-cell-date', 'mtime')
      );
      return head;
    }
    function emptyState(icon, title, subtitle, withActions) { const box = el('div', 'kos-files-empty');
      box.append(el('div', 'kos-files-empty-icon', icon), el('div', 'kos-files-empty-title', title));
      if (subtitle) { const sub = el('div', null, subtitle);
        sub.style.cssText = 'font-size:13px;line-height:1.6';
        box.appendChild(sub);
      }
      if (withActions) { const row = el('div', null);
        row.style.cssText = 'display:flex;gap:8px;margin-top:8px';
        row.append( makeBtn('📁 新增資料夾', '', () => createNew('dir')), makeBtn('📄 新增檔案', '', () => createNew('file'))
        );
        box.appendChild(row);
      }
      return box;
    }
    function renderMain() { mainEl.innerHTML = '';
      itemEls = {};
      const list = displayed();
      if (searchMode) { const info = el('div', 'kos-files-muted', '🔍 在 ' + cwd + ' 內搜尋「' + searchQuery + '」：找到 ' + list.length + ' 個結果（按 Esc 清除搜尋）');
        info.style.cssText = 'font-size:13px;margin-bottom:10px';
        mainEl.appendChild(info);
        if (list.length === 0) { mainEl.appendChild(emptyState('🔍', '找不到符合的項目', '沒有名稱包含「' + searchQuery + '」的檔案或資料夾。', false));
        } else { mainEl.appendChild(buildListHeader(true));
          list.forEach((item, index) => mainEl.appendChild(buildListRow(item, index, true)));
        }
      } else if (list.length === 0) { mainEl.appendChild(emptyState('📂', '此資料夾是空的', '這裡還沒有任何檔案或資料夾。', true));
      } else if (view === 'grid') { const grid = el('div', 'kos-files-grid');
        list.forEach((item, index) => grid.appendChild(buildGridItem(item, index)));
        mainEl.appendChild(grid);
      } else { mainEl.appendChild(buildListHeader(false));
        list.forEach((item, index) => mainEl.appendChild(buildListRow(item, index, false)));
      }
      updateSelectionUI();
    }
    function updateStatus() { const list = displayed();
      let text = searchMode ? '搜尋結果 ' + list.length + ' 個' : list.length + ' 個項目';
      if (selection.size > 0) { let total = 0, measurable = true;
        const byPath = {};
        list.forEach((item) => { byPath[item.path] = item; });
        selection.forEach((path) => { const item = byPath[path];
          if (!item) { measurable = false; return; }
          if (item.isDir) { const du = fsDu(path);
            if (du === null) measurable = false; else total += du;
          } else if (typeof item.size === 'number') total += item.size;
        });
        text += ' · 已選 ' + selection.size + ' 個' + (measurable ? '（' + fmtSize(total) + '）' : '');
      }
      statusLeft.textContent = text;
      statusRight.textContent = cwd;
      statusRight.title = cwd;
    }
    function updateSelectionUI() { Object.keys(itemEls).forEach((path) => { itemEls[path].classList.toggle('kos-files-selected', selection.has(path));
      });
      updateStatus();
      updateToolbar();
    }
    const renderAll = () => { updateToolbar();
      renderBreadcrumb();
      renderSidebar();
      renderMain();
    };
    /* ---- selection ---- */
    function handleItemClick(event, item, index) { const list = displayed();
      if (event.shiftKey && anchorIndex !== null && anchorIndex >= 0 && anchorIndex < list.length) { const from = Math.min(anchorIndex, index);
        const to = Math.max(anchorIndex, index);
        if (!(event.ctrlKey || event.metaKey)) selection = new Set();
        for (let i = from; i <= to; i++) selection.add(list[i].path);
        focusIndex = index;
      } else if (event.ctrlKey || event.metaKey) { if (selection.has(item.path)) selection.delete(item.path);
        else selection.add(item.path);
        anchorIndex = focusIndex = index;
      } else { selection = new Set([item.path]);
        anchorIndex = focusIndex = index;
      }
      updateSelectionUI();
      focusRoot();
    }
    function selectAll() { selection = new Set(displayed().map((item) => item.path));
      anchorIndex = focusIndex = displayed().length ? 0 : null;
      updateSelectionUI();
    }
    function clearSelection() { if (selection.size === 0) return;
      selection = new Set();
      anchorIndex = focusIndex = null;
      updateSelectionUI();
    }
    const selectedItems = () =>
      displayed().filter((item) => selection.has(item.path));
    function focusRoot() { try { root.focus({ preventScroll: true }); }
      catch (e) { try { root.focus(); } catch (e2) { /* noop */ } }
    }
    function scrollItemIntoView(path) { const node = itemEls[path];
      if (node && typeof node.scrollIntoView === 'function') { try { node.scrollIntoView({ block: 'nearest' }); } catch (e) { /* noop */ }
      }
    }
    /* ---- navigation + refresh ---- */
    function setWindowTitle() { try {
        if (win && typeof win.setTitle === 'function') { win.setTitle('檔案總管 — ' + (cwd === '/' ? '/' : basenamePath(cwd)));
        }
      } catch (e) { /* title is cosmetic */ }
    }
    function refresh(selectName) { /* If cwd vanished (deleted elsewhere), walk up to a live ancestor. */
      if (!fsIsDir(cwd)) { let fallback = cwd;
        while (fallback !== '/' && !fsIsDir(fallback)) fallback = dirnamePath(fallback);
        if (fallback !== cwd) { cwd = fallback;
          if (historyIndex >= 0) history[historyIndex] = cwd;
          searchMode = false;
          searchQuery = '';
          searchInput.value = '';
          showBanner('原資料夾已被刪除或移動，已返回 ' + cwd, 'info');
        }
      }
      try { const raw = fs.list(cwd) || [];
        items = sortItems(raw.map((entry) => enrich(entry, cwd)));
      } catch (err) { items = [];
        showError(err, '無法讀取資料夾 ' + cwd);
      }
      if (searchMode) searchResults = computeSearch(searchQuery);
      const visible = {};
      displayed().forEach((item) => { visible[item.path] = true; });
      selection.forEach((path) => { if (!visible[path]) selection.delete(path); });
      if (selectName && !searchMode) { items.forEach((item, index) => { if (item.name === selectName) { selection = new Set([item.path]);
            anchorIndex = focusIndex = index;
          }
        });
      }
      setWindowTitle();
      renderAll();
      if (selectName) scrollItemIntoView(joinPath(cwd, selectName));
    }
    function navigate(path, options) { options = options || {};
      const target = normalizePath(path, cwd);
      const st = fsStat(target);
      if (!st) { showBanner('找不到路徑：' + target); return false; }
      if (!isDirType(st.type)) { openFilePath(target); return false; }
      if (options.push !== false && target !== cwd) { history = history.slice(0, historyIndex + 1);
        history.push(target);
        historyIndex = history.length - 1;
      }
      cwd = target;
      if (!options.keepSearch) { searchMode = false;
        searchQuery = '';
        searchInput.value = '';
      }
      selection = new Set();
      anchorIndex = focusIndex = null;
      mainEl.scrollTop = 0;
      refresh(options.selectName);
      return true;
    }
    function historyGo(delta) { const next = historyIndex + delta;
      if (next < 0 || next >= history.length) return;
      historyIndex = next;
      cwd = history[historyIndex];
      searchMode = false;
      searchQuery = '';
      searchInput.value = '';
      selection = new Set();
      anchorIndex = focusIndex = null;
      refresh();
    }
    const goBack = () => historyGo(-1);
    const goForward = () => historyGo(1);
    const goUp = () => { if (cwd !== '/') navigate(dirnamePath(cwd)); };
    /* editable path bar */
    let editingPath = false;
    function startPathEdit() { editingPath = true;
      breadcrumb.style.display = 'none';
      pathEditBtn.style.display = 'none';
      pathInput.style.display = 'block';
      pathInput.value = cwd;
      setTimeout(() => { try { pathInput.focus(); pathInput.select(); } catch (e) { /* noop */ }
      }, 0);
    }
    function endPathEdit() { editingPath = false;
      pathInput.style.display = 'none';
      breadcrumb.style.display = 'flex';
      pathEditBtn.style.display = '';
    }
    on(pathInput, 'keydown', (e) => { e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault();
        const value = pathInput.value;
        endPathEdit();
        if (navigate(value)) focusRoot();
      } else if (e.key === 'Escape') { e.preventDefault();
        endPathEdit();
        focusRoot();
      }
    });
    on(pathInput, 'blur', () => { if (editingPath) endPathEdit(); });
    on(pathWrap, 'dblclick', (e) => { if (e.target === pathWrap || e.target === breadcrumb) startPathEdit();
    });
    /* ---- opening files / terminal ---- */
    function openFilePath(path) { if (typeof KOS.openFile !== 'function') { showBanner('無法開啟 ' + basenamePath(path) + '：找不到對應的應用程式。');
        return;
      }
      try { KOS.openFile(path); }
      catch (err) { showError(err, '無法開啟 ' + basenamePath(path)); }
    }
    const openItem = (item) => { if (item.isDir) navigate(item.path); else openFilePath(item.path);
    };
    const locateItem = (item) => { navigate(item.dir, { selectName: item.name });
      focusRoot();
    };
    function openTerminal(dirPath) { if (typeof KOS.openApp !== 'function') { showBanner('終端機應用程式尚未就緒。');
        return;
      }
      try { if (KOS.openApp('terminal', { cwd: dirPath, path: dirPath }) === false) { showBanner('找不到終端機應用程式。');
        }
      } catch (err) { showError(err, '無法開啟終端機'); }
    }
    /* ---- file operations ---- */
    const splitName = (name, isDir) => { if (isDir) return { base: name, ext: '' };
      const dot = name.lastIndexOf('.');
      return dot <= 0 ? { base: name, ext: '' } : { base: name.slice(0, dot), ext: name.slice(dot) };
    };
    /* First free name in dirPath: name, "name 複本", "name 複本 (2)"… */
    function uniqueName(dirPath, name, isDir) { if (!fsExists(joinPath(dirPath, name))) return name;
      const parts = splitName(name, isDir);
      let candidate = parts.base + ' 複本' + parts.ext;
      let n = 2;
      while (fsExists(joinPath(dirPath, candidate))) { candidate = parts.base + ' 複本 (' + n + ')' + parts.ext;
        n++;
      }
      return candidate;
    }
    function createNew(kind) { const isDir = kind === 'dir';
      const suggestion = uniqueName(cwd, isDir ? '新資料夾' : '未命名.txt', isDir);
      showDialog({ title: isDir ? '📁 新增資料夾' : '📄 新增檔案', message: '在 ' + cwd + ' 建立' + (isDir ? '資料夾' : '檔案') + '：', inputValue: suggestion,
        placeholder: isDir ? '資料夾名稱' : '檔案名稱（例如 筆記.txt）', confirmText: '建立',
        selectRange: [0, splitName(suggestion, isDir).base.length], validate: (value) => validateName(value, cwd, null)
      }).then((value) => { if (value === null) return;
        const name = value.trim();
        try { if (isDir) fs.mkdir(joinPath(cwd, name));
          else fs.write(joinPath(cwd, name), '');
        } catch (err) { showError(err, '建立失敗'); return; }
        hideBanner();
        refresh(name);
        focusRoot();
      });
    }
    function renameItem(item) { showDialog({ title: '✏️ 重新命名', message: '將「' + item.name + '」重新命名為：', inputValue: item.name, confirmText: '重新命名',
        selectRange: [0, splitName(item.name, item.isDir).base.length], validate: (value) => validateName(value, item.dir, item.path)
      }).then((value) => { if (value === null) return;
        const name = value.trim();
        if (name === item.name) return;
        try { fs.mv(item.path, joinPath(item.dir, name)); }
        catch (err) { showError(err, '重新命名失敗'); return; }
        selection = new Set([joinPath(item.dir, name)]);
        if (searchMode) refresh(); else refresh(name);
        focusRoot();
      });
    }
    function deleteSelection() { const targets = selectedItems();
      if (targets.length === 0) return;
      const names = targets.slice(0, 8).map((item) =>
        '• ' + item.name + (item.isDir ? '（資料夾，含全部內容）' : ''));
      if (targets.length > 8) names.push('…以及另外 ' + (targets.length - 8) + ' 個項目');
      showDialog({ title: '🗑️ 刪除 ' + targets.length + ' 個項目？', message: '確定要永久刪除以下項目嗎？此操作無法復原。\n\n' + names.join('\n'), confirmText: '刪除',
        danger: true
      }).then((confirmed) => { if (!confirmed) return;
        const failures = [];
        targets.forEach((item) => { try { fs.rm(item.path, item.isDir); }
          catch (err) { failures.push(item.name + '（' + errorMessage(err) + '）'); }
        });
        selection = new Set();
        anchorIndex = focusIndex = null;
        refresh();
        if (failures.length) showBanner('部分項目刪除失敗：' + failures.join('、'));
        else notifyUser('檔案總管', '已刪除 ' + targets.length + ' 個項目', '🗑️');
        focusRoot();
      });
    }
    function setClipboard(op) { const paths = selectedItems().map((item) => item.path);
      if (paths.length === 0) return;
      KOS._clipboard = { op, paths };
      updateToolbar();
      showBanner('已' + (op === 'copy' ? '複製' : '剪下') + ' ' + paths.length + ' 個項目，可在其他資料夾貼上（Ctrl+V）。', 'info');
    }
    const copySelection = () => setClipboard('copy');
    const cutSelection = () => setClipboard('cut');
    function pasteInto(targetDir) { const clip = KOS._clipboard;
      if (!clip || !Array.isArray(clip.paths) || clip.paths.length === 0) { showBanner('剪貼簿是空的，沒有可貼上的項目。', 'info');
        return;
      }
      if (!fsIsDir(targetDir)) { showBanner('貼上目標不是資料夾：' + targetDir);
        return;
      }
      const pastedNames = [];
      const failures = [];
      let skipped = 0;
      clip.paths.forEach((src) => { const st = fsStat(src);
        if (!st) { failures.push(basenamePath(src) + '（來源已不存在）'); return; }
        const srcIsDir = isDirType(st.type);
        if (srcIsDir && (targetDir === src || targetDir.indexOf(src + '/') === 0)) { failures.push(basenamePath(src) + '（不能把資料夾貼到它自己裡面）');
          return;
        }
        if (clip.op === 'cut' && dirnamePath(src) === targetDir) { skipped++; return; }
        const destName = uniqueName(targetDir, basenamePath(src), srcIsDir);
        try { if (clip.op === 'cut') fs.mv(src, joinPath(targetDir, destName));
          else fs.cp(src, joinPath(targetDir, destName));
          pastedNames.push(destName);
        } catch (err) { failures.push(basenamePath(src) + '（' + errorMessage(err) + '）');
        }
      });
      if (clip.op === 'cut' && failures.length === 0) { KOS._clipboard = { op: 'copy', paths: [] };
      }
      refresh();
      if (targetDir === cwd && pastedNames.length > 0) { selection = new Set(pastedNames.map((name) => joinPath(cwd, name)));
        updateSelectionUI();
      }
      if (failures.length) showBanner('貼上時發生問題：' + failures.join('、'));
      else if (pastedNames.length > 0) { showBanner('已貼上 ' + pastedNames.length + ' 個項目到 ' + targetDir + '。', 'info');
      } else if (skipped > 0) { showBanner('項目已在這個資料夾裡，沒有移動任何東西。', 'info');
      }
      focusRoot();
    }
    /* ---- search (recursive from cwd) ---- */
    function computeSearch(query) { const needle = String(query || '').trim().toLowerCase();
      if (!needle) return [];
      const results = [];
      let visited = 0;
      const stack = [{ path: cwd, depth: 0 }];
      while (stack.length > 0 && results.length < SEARCH_RESULT_LIMIT && visited < SEARCH_VISIT_LIMIT) { const current = stack.pop();
        let entries;
        try { entries = fs.list(current.path) || []; } catch (e) { continue; }
        for (let i = 0; i < entries.length; i++) { visited++;
          const item = enrich(entries[i], current.path);
          if (item.name.toLowerCase().indexOf(needle) >= 0) { results.push(item);
            if (results.length >= SEARCH_RESULT_LIMIT) break;
          }
          if (item.isDir && current.depth < 24) { stack.push({ path: item.path, depth: current.depth + 1 });
          }
        }
      }
      results.sort((a, b) => { if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        return a.path.localeCompare(b.path, 'zh-Hant', { numeric: true });
      });
      return results;
    }
    function runSearch(query) { searchQuery = String(query || '').trim();
      if (!searchQuery) { clearSearch(); return; }
      searchMode = true;
      selection = new Set();
      anchorIndex = focusIndex = null;
      refresh();
    }
    function clearSearch() { const wasSearching = searchMode;
      searchMode = false;
      searchQuery = '';
      searchResults = [];
      searchInput.value = '';
      if (wasSearching) { selection = new Set();
        anchorIndex = focusIndex = null;
        refresh();
      }
    }
    on(searchInput, 'input', () => { if (searchTimer) clearTimeout(searchTimer);
      const value = searchInput.value;
      if (!value.trim()) { clearSearch(); return; }
      searchTimer = setTimeout(() => runSearch(value), 220);
    });
    on(searchInput, 'keydown', (e) => { e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault();
        if (searchTimer) clearTimeout(searchTimer);
        runSearch(searchInput.value);
        focusRoot();
      } else if (e.key === 'Escape') { e.preventDefault();
        clearSearch();
        focusRoot();
      }
    });
    /* ---- main-area mouse handling ---- */
    on(mainEl, 'click', (e) => { const onItem = e.target.closest && e.target.closest('[data-kos-path]');
      if (!onItem && e.target.tagName !== 'BUTTON') { clearSelection();
        focusRoot();
      }
    });
    on(mainEl, 'contextmenu', (e) => { if (e.target.closest && e.target.closest('[data-kos-path]')) return;
      e.preventDefault();
      showEmptyMenu(e);
    });
    on(root, 'mousedown', (e) => { const tag = e.target && e.target.tagName;
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && tag !== 'BUTTON') {
        focusRoot(); // keep shortcuts working without stealing button clicks
      }
    });
    /* ---- keyboard ---- */
    function moveSelection(delta, extend) { const list = displayed();
      if (list.length === 0) return;
      let current = focusIndex;
      if (current === null || current < 0 || current >= list.length) { current = delta > 0 ? -1 : list.length;
      }
      const next = Math.max(0, Math.min(list.length - 1, current + delta));
      focusIndex = next;
      if (extend && anchorIndex !== null && anchorIndex >= 0 && anchorIndex < list.length) { const from = Math.min(anchorIndex, next);
        const to = Math.max(anchorIndex, next);
        selection = new Set();
        for (let i = from; i <= to; i++) selection.add(list[i].path);
      } else { anchorIndex = next;
        selection = new Set([list[next].path]);
      }
      updateSelectionUI();
      scrollItemIntoView(list[next].path);
    }
    const gridColumns = () =>
      Math.max(1, Math.floor((mainEl.clientWidth - 24) / 110));
    function typeAhead(char) { typeAheadBuffer += char.toLowerCase();
      if (typeAheadTimer) clearTimeout(typeAheadTimer);
      typeAheadTimer = setTimeout(() => { typeAheadBuffer = ''; }, 850);
      const list = displayed();
      const find = (prefix) => { for (let i = 0; i < list.length; i++) { if (list[i].name.toLowerCase().indexOf(prefix) === 0) return i;
        }
        return -1;
      };
      let index = find(typeAheadBuffer);
      if (index < 0 && typeAheadBuffer.length > 1) { typeAheadBuffer = char.toLowerCase();
        index = find(typeAheadBuffer);
      }
      if (index >= 0) { anchorIndex = focusIndex = index;
        selection = new Set([list[index].path]);
        updateSelectionUI();
        scrollItemIntoView(list[index].path);
      }
    }
    on(root, 'keydown', (e) => { const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key;
      if (key === 'Escape') { if (menuEl) { closeMenu(); e.preventDefault(); }
        else if (searchMode) { clearSearch(); e.preventDefault(); }
        else clearSelection();
        return;
      }
      if (mod && (key === 'c' || key === 'C')) { if (selection.size) { e.preventDefault(); copySelection(); }
        return;
      }
      if (mod && (key === 'x' || key === 'X')) { if (selection.size) { e.preventDefault(); cutSelection(); }
        return;
      }
      if (mod && (key === 'v' || key === 'V')) { e.preventDefault(); pasteInto(cwd); return;
      }
      if (mod && (key === 'a' || key === 'A')) { e.preventDefault(); selectAll(); return;
      }
      if (mod && (key === 'l' || key === 'L')) { e.preventDefault(); startPathEdit(); return;
      }
      if (mod && (key === 'f' || key === 'F')) { e.preventDefault();
        try { searchInput.focus(); searchInput.select(); } catch (err) { /* noop */ }
        return;
      }
      if (e.altKey && key === 'ArrowLeft') { e.preventDefault(); goBack(); return; }
      if (e.altKey && key === 'ArrowRight') { e.preventDefault(); goForward(); return; }
      if (mod || e.altKey) return;
      const vertical = (view === 'grid' && !searchMode) ? gridColumns() : 1;
      switch (key) { case 'Delete': if (selection.size) { e.preventDefault(); deleteSelection(); }
          break;
        case 'F2': { const chosen = selectedItems();
          if (chosen.length === 1) { e.preventDefault(); renameItem(chosen[0]); }
          break;
        }
        case 'Enter': { const targets = selectedItems();
          if (targets.length === 1) { e.preventDefault(); openItem(targets[0]); }
          else if (targets.length > 1) { e.preventDefault();
            const files = targets.filter((item) => !item.isDir);
            if (files.length) files.forEach((item) => openFilePath(item.path));
            else navigate(targets[0].path);
          }
          break;
        }
        case 'Backspace': e.preventDefault(); goBack();
          break;
        case 'ArrowDown': e.preventDefault(); moveSelection(vertical, e.shiftKey);
          break;
        case 'ArrowUp': e.preventDefault(); moveSelection(-vertical, e.shiftKey);
          break;
        case 'ArrowRight': e.preventDefault(); moveSelection(1, e.shiftKey);
          break;
        case 'ArrowLeft': e.preventDefault(); moveSelection(-1, e.shiftKey);
          break;
        case 'Home': e.preventDefault(); focusIndex = null; moveSelection(-100000, false);
          break;
        case 'End': e.preventDefault(); focusIndex = null; moveSelection(100000, false);
          break;
        default: if (key && key.length === 1 && key !== ' ') typeAhead(key);
          break;
      }
    });
    /* ---- live refresh via KOS.fs.watch ---- */
    function scheduleRefresh() { if (destroyed) return;
      if (watchTimer) clearTimeout(watchTimer);
      watchTimer = setTimeout(() => { watchTimer = null;
        if (!destroyed) refresh();
      }, 160);
    }
    function onFsWatch(event) { if (destroyed) return;
      const path = event && typeof event.path === 'string' ? normalizePath(event.path, '/') : null;
      if (!path) { scheduleRefresh(); return; }
      const affectsCwd = path === cwd || dirnamePath(path) === cwd ||        // 直接子項目增刪改
        cwd.indexOf(path + '/') === 0 ||     // 祖先被改動／刪除
        path.indexOf(cwd + '/') === 0;       // 子樹變動（搜尋結果／用量）
      if (affectsCwd) scheduleRefresh();
      else { if (watchTimer) clearTimeout(watchTimer);
        watchTimer = setTimeout(() => { watchTimer = null;
          if (!destroyed) renderSidebar(); // keep the storage bar honest
        }, 400);
      }
    }
    try { if (typeof fs.watch === 'function') { const maybeUnsub = fs.watch(onFsWatch);
        if (typeof maybeUnsub === 'function') unwatch = maybeUnsub;
      }
    } catch (e) { unwatch = null; } // watch is an enhancement, not a requirement
    /* ---- cleanup + initial navigation ---- */
    function cleanup() { if (destroyed) return;
      destroyed = true;
      [typeAheadTimer, searchTimer, watchTimer, bannerTimer].forEach((t) => { if (t) clearTimeout(t);
      });
      closeMenu();
      closeDialog(null);
      if (unwatch) { try { unwatch(); } catch (e) { /* noop */ }
        unwatch = null;
      }
    }
    try { if (win && typeof win.onClose === 'function') win.onClose(cleanup);
    } catch (e) { /* no onClose: closure is GC'd with the DOM */ }
    let startPath = args && (args.path || args.cwd) ? normalizePath(args.path || args.cwd, HOME) : HOME;
    const startStat = fsStat(startPath);
    if (startStat && !isDirType(startStat.type)) { startPath = dirnamePath(startPath);
    } else if (!startStat) { pendingBanner = '找不到起始路徑 ' + startPath + '，已開啟家目錄。';
      startPath = fsIsDir(HOME) ? HOME : '/';
    }
    cwd = startPath;
    history = [cwd];
    historyIndex = 0;
    refresh();
    if (pendingBanner) showBanner(pendingBanner, 'info');
    setTimeout(focusRoot, 0);
  }
  if (typeof document !== 'undefined' && KOS.registerApp) { KOS.registerApp({ id: 'files', name: '檔案總管',
      icon: '🗂️', category: '系統', width: 860, height: 540, open: openFiles
    });
  }
})();
