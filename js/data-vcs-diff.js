/* WhiskyBoss Everything — data-vcs-diff.js
 * 差異與合併函式庫 (diff / merge library) for the git-like VCS.
 * Plain script, zero dependencies, no DOM access: every function here is a
 * pure string/array transformation, so the whole file loads headlessly in
 * Node and in the browser alike.
 *
 * Algorithms implemented from scratch:
 *   - Myers O(ND) greedy algorithm with V-array trace + backtracking
 *     (E. W. Myers, "An O(ND) Algorithm and Its Variations", 1986),
 *     with common prefix/suffix trimming before the search.
 *   - Patience diff (Bram Cohen): anchor on lines unique to both sides,
 *     take a longest increasing subsequence of the anchors, recurse.
 *   - Histogram diff (as in git): split on the lowest-occurrence common
 *     element, recurse on both sides of the best contiguous match.
 *   - Three-way merge built from base-relative change ranges, so edits to
 *     neighbouring lines by different sides still merge cleanly.
 *
 * Op representation used everywhere:
 *   { type: 'same' | 'add' | 'del', text, aIndex, bIndex }
 * For 'same', aIndex/bIndex are the positions in the two inputs.
 * For 'del',  aIndex is the deleted position and bIndex is the insertion
 *             point in b (the b cursor when the deletion happens).
 * For 'add',  bIndex is the added position and aIndex is the insertion
 *             point in a (the a cursor when the addition happens).
 * Within one change block deletions are always emitted before additions.
 */
globalThis.KOS = globalThis.KOS || {};
(function () {
  'use strict';
  var KOS = globalThis.KOS;
  KOS.data = KOS.data || {};

  /* ------------------------------------------------------------------ */
  /* Small shared helpers                                                */
  /* ------------------------------------------------------------------ */

  function isArray(v) { return Array.isArray(v); }

  function toText(v) {
    if (v === null || v === undefined) return '';
    return String(v);
  }

  function clampInt(v, lo, hi, fallback) {
    var n = Math.floor(Number(v));
    if (!isFinite(n)) return fallback;
    if (n < lo) return lo;
    if (n > hi) return hi;
    return n;
  }

  function arraysEqual(a, b, keyFn) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      var av = keyFn ? keyFn(a[i]) : a[i];
      var bv = keyFn ? keyFn(b[i]) : b[i];
      if (av !== bv) return false;
    }
    return true;
  }

  function countOccurrences(items, keyFn) {
    var map = new Map();
    for (var i = 0; i < items.length; i++) {
      var key = keyFn ? keyFn(items[i]) : items[i];
      var entry = map.get(key);
      if (!entry) {
        entry = { key: key, count: 0, firstIndex: i, indices: [] };
        map.set(key, entry);
      }
      entry.count++;
      entry.indices.push(i);
    }
    return map;
  }

  /* ------------------------------------------------------------------ */
  /* Line splitting / joining                                            */
  /* ------------------------------------------------------------------ */

  // Detect the dominant line ending of a text: '\r\n', '\n' or '\r'.
  function detectEol(text) {
    var s = toText(text);
    var crlf = 0;
    var lf = 0;
    var cr = 0;
    for (var i = 0; i < s.length; i++) {
      if (s[i] === '\r') {
        if (s[i + 1] === '\n') { crlf++; i++; }
        else cr++;
      } else if (s[i] === '\n') {
        lf++;
      }
    }
    if (crlf === 0 && lf === 0 && cr === 0) return '\n';
    if (crlf >= lf && crlf >= cr) return '\r\n';
    if (cr > lf) return '\r';
    return '\n';
  }

  function hasTrailingNewline(text) {
    var s = toText(text);
    return s.length > 0 && (s[s.length - 1] === '\n' || s[s.length - 1] === '\r');
  }

  // Normalize every line ending to the requested one (default '\n').
  function normalizeLineEndings(text, eol) {
    var target = eol || '\n';
    return toText(text).replace(/\r\n|\r|\n/g, target);
  }

  /* Split text into lines without terminators.
   * ''        -> []
   * 'a'       -> ['a']          (no trailing newline)
   * 'a\n'     -> ['a']          (trailing newline)
   * 'a\n\n'   -> ['a', '']      (one blank line, trailing newline)
   * CRLF and lone CR are both treated as line breaks, so the returned
   * lines never carry a stray '\r'. Use splitLinesInfo when the caller
   * also needs the trailing-newline / EOL facts to round-trip exactly. */
  function splitLines(text) {
    var s = toText(text);
    if (s === '') return [];
    var parts = s.split(/\r\n|\r|\n/);
    if (hasTrailingNewline(s)) parts.pop();
    return parts;
  }

  function splitLinesInfo(text) {
    var s = toText(text);
    return {
      lines: splitLines(s),
      trailingNewline: hasTrailingNewline(s),
      eol: detectEol(s),
      empty: s === ''
    };
  }

  /* Join lines back into text. opts: { trailingNewline=true, eol='\n' }.
   * An empty line array always joins to the empty string. */
  function joinLines(lines, opts) {
    opts = opts || {};
    var arr = isArray(lines) ? lines : [];
    if (arr.length === 0) return '';
    var eol = opts.eol || '\n';
    var out = arr.join(eol);
    if (opts.trailingNewline !== false) out += eol;
    return out;
  }

  // Accept either a text string or an array of lines/tokens.
  function asLines(input, opts) {
    if (isArray(input)) return input.slice();
    var text = toText(input);
    if (opts && opts.normalizeEol === false) {
      // Caller insists on literal '\n' splitting only; a '\r' then stays
      // attached to its line, which is occasionally what a VCS wants when
      // the carriage return itself is the change being tracked.
      if (text === '') return [];
      var parts = text.split('\n');
      if (text[text.length - 1] === '\n') parts.pop();
      return parts;
    }
    return splitLines(text);
  }

  /* ------------------------------------------------------------------ */
  /* Equality keys (ignore-whitespace / ignore-case support)             */
  /* ------------------------------------------------------------------ */

  /* Build the key function used to decide whether two lines match.
   * opts.ignoreWhitespace: false | true | 'all' | 'trailing' | 'leading'
   *                        | 'amount' (collapse runs, trim ends)
   * opts.ignoreCase:       compare lower-cased
   * opts.ignoreBlankLines: every blank line shares one sentinel key, so
   *                        blank lines match each other anywhere.
   * A caller supplied opts.keyFn always wins. */
  function makeKeyFn(opts) {
    opts = opts || {};
    if (typeof opts.keyFn === 'function') return opts.keyFn;
    var ws = opts.ignoreWhitespace;
    var ignoreCase = !!opts.ignoreCase;
    var ignoreBlank = !!opts.ignoreBlankLines;
    if (!ws && !ignoreCase && !ignoreBlank) return null;
    return function (line) {
      var s = String(line);
      if (ignoreBlank && /^\s*$/.test(s)) return '\u0000blank';
      if (ws === true || ws === 'all') {
        s = s.replace(/\s+/g, '');
      } else if (ws === 'trailing') {
        s = s.replace(/\s+$/, '');
      } else if (ws === 'leading') {
        s = s.replace(/^\s+/, '');
      } else if (ws === 'amount' || ws === 'collapse') {
        s = s.replace(/\s+/g, ' ').replace(/^ | $/g, '');
      }
      if (ignoreCase) s = s.toLowerCase();
      return s;
    };
  }

  function keysOf(items, keyFn) {
    if (!keyFn) return items;
    var out = new Array(items.length);
    for (var i = 0; i < items.length; i++) out[i] = keyFn(items[i]);
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Tokenizers for word / char / sentence level diffs                   */
  /* ------------------------------------------------------------------ */

  /* Split into word tokens whose concatenation is exactly the input.
   * Latin words (with inner apostrophes) stay whole, runs of whitespace
   * stay whole, CJK characters are one token each (grouping a whole
   * Chinese sentence into one "word" would make inline diffs useless),
   * and every other character is its own token. */
  var WORD_RE = /\s+|[A-Za-z0-9_]+(?:'[A-Za-z]+)?|[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]|[^\s]/g;

  function tokenizeWords(text) {
    var s = toText(text);
    if (s === '') return [];
    var tokens = s.match(WORD_RE);
    return tokens || [];
  }

  /* Split into characters. opts.granularity:
   * 'grapheme' (default) user-perceived characters via Intl.Segmenter
   *            when available, so emoji ZWJ sequences and combining
   *            marks are never torn apart;
   * 'codepoint' Unicode code points (Array.from);
   * 'codeunit'  raw UTF-16 code units. */
  function tokenizeChars(text, opts) {
    var s = toText(text);
    if (s === '') return [];
    var granularity = (opts && opts.granularity) || 'grapheme';
    if (granularity === 'codeunit') return s.split('');
    if (granularity === 'grapheme' &&
        typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      try {
        var segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
        var out = [];
        var iterator = segmenter.segment(s)[Symbol.iterator]();
        var step = iterator.next();
        while (!step.done) {
          out.push(step.value.segment);
          step = iterator.next();
        }
        return out;
      } catch (err) {
        /* fall through to code points */
      }
    }
    return Array.from(s);
  }

  /* Split into sentences, keeping trailing whitespace with its sentence
   * so concatenation round-trips. Handles CJK sentence punctuation. */
  function tokenizeSentences(text) {
    var s = toText(text);
    if (s === '') return [];
    var parts = s.match(/[^.!?。！？…]+[.!?。！？…]*\s*|\s+/g);
    return parts && parts.join('') === s ? parts : [s];
  }

  /* ------------------------------------------------------------------ */
  /* HTML escaping (pure string work, safe headlessly)                   */
  /* ------------------------------------------------------------------ */

  function escapeHtml(value) {
    return toText(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  var escapeAttr = escapeHtml;

  /* ------------------------------------------------------------------ */
  /* Op construction helpers                                             */
  /* ------------------------------------------------------------------ */

  function makeOp(type, text, aIndex, bIndex) {
    return { type: type, text: text, aIndex: aIndex, bIndex: bIndex };
  }

  /* Reorder each change block so deletions precede additions. Myers and
   * patience may interleave them; every consumer (unified format, merge,
   * side-by-side rendering) expects the conventional grouped form. The
   * aIndex/bIndex of each op are untouched, only emission order changes. */
  function groupChangeBlocks(ops) {
    var out = [];
    var i = 0;
    while (i < ops.length) {
      if (ops[i].type === 'same') {
        out.push(ops[i]);
        i++;
        continue;
      }
      var dels = [];
      var adds = [];
      while (i < ops.length && ops[i].type !== 'same') {
        if (ops[i].type === 'del') dels.push(ops[i]);
        else adds.push(ops[i]);
        i++;
      }
      for (var d = 0; d < dels.length; d++) out.push(dels[d]);
      for (var a = 0; a < adds.length; a++) out.push(adds[a]);
    }
    return out;
  }

  /* Merge adjacent ops of the same type into one op with concatenated
   * text. Right for word/char diffs; for line diffs pass
   * opts.joiner = '\n' only if the caller really wants merged blocks. */
  function coalesceOps(ops, opts) {
    opts = opts || {};
    var joiner = opts.joiner || '';
    var out = [];
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i];
      var last = out[out.length - 1];
      if (last && last.type === op.type) {
        last.text = last.text + joiner + op.text;
      } else {
        out.push(makeOp(op.type, op.text, op.aIndex, op.bIndex));
      }
    }
    return out;
  }

  /* Semantic cleanup for token diffs (diff-match-patch style): a tiny
   * 'same' island between two edits reads better as part of the edit.
   * e.g. del "cat", same " ", add "dog"  ->  del "cat ", add " dog" is
   * NOT what we do; instead the island is duplicated into a del and an
   * add so both sides still reconstruct exactly:
   * del "cat", del " ", add " ", add "dog" (then coalesced).
   * Only islands no longer than both neighbouring edits are absorbed,
   * and never when the island contains a newline (line structure is
   * meaningful). opts.maxIsland caps the island length in characters. */
  function semanticCleanup(ops, opts) {
    opts = opts || {};
    var maxIsland = opts.maxIsland === undefined ? Infinity : opts.maxIsland;
    var work = coalesceOps(groupChangeBlocks(ops));
    var changed = true;
    var guard = 0;
    while (changed && guard++ < 100) {
      changed = false;
      for (var i = 1; i < work.length - 1; i++) {
        var prev = work[i - 1];
        var island = work[i];
        var next = work[i + 1];
        if (island.type !== 'same') continue;
        if (prev.type === 'same' || next.type === 'same') continue;
        if (island.text.indexOf('\n') !== -1) continue;
        if (island.text.length > maxIsland) continue;
        if (island.text.length > prev.text.length) continue;
        if (island.text.length > next.text.length) continue;
        var replacement = [
          makeOp('del', island.text, island.aIndex, island.bIndex),
          makeOp('add', island.text, island.aIndex, island.bIndex)
        ];
        work.splice.apply(work, [i, 1].concat(replacement));
        work = coalesceOps(groupChangeBlocks(work));
        changed = true;
        break;
      }
    }
    return work;
  }

  /* Slide pure insertion/deletion blocks downward over identical lines,
   * the way git's xdl_change_compact does, so an inserted duplicate line
   * is attributed to the last possible position. Opt-in because it moves
   * aIndex/bIndex attribution; reconstruction is unaffected.
   * opts.preferBlankBoundary stops the slide when the block would end
   * right after a blank line, which reads better in source code. */
  function slideChangeBlocks(ops, aItems, bItems, opts) {
    opts = opts || {};
    var result = ops.map(function (op) {
      return makeOp(op.type, op.text, op.aIndex, op.bIndex);
    });
    var i = 0;
    while (i < result.length) {
      if (result[i].type === 'same') { i++; continue; }
      var j = i;
      var types = {};
      while (j < result.length && result[j].type !== 'same') {
        types[result[j].type] = true;
        j++;
      }
      var pureAdd = types.add && !types.del;
      var pureDel = types.del && !types.add;
      if ((pureAdd || pureDel) && j < result.length) {
        var block = result.slice(i, j);
        var nextSame = result[j];
        var firstText = block[0].text;
        if (nextSame.text === firstText) {
          var blankStop = opts.preferBlankBoundary &&
            /^\s*$/.test(block[block.length - 1].text);
          if (!blankStop) {
            // Rotate: the following 'same' line moves before the block,
            // and the block's texts rotate so the duplicated line is
            // now the last line of the block.
            var rotated = block.slice(1).concat([block[0]]);
            var aCursor = nextSame.aIndex;
            var bCursor = nextSame.bIndex;
            var rebuilt = [makeOp('same', nextSame.text, aCursor, bCursor)];
            if (pureAdd) {
              aCursor += 1;
              bCursor += 1;
              for (var k = 0; k < rotated.length; k++) {
                rebuilt.push(makeOp('add', rotated[k].text, aCursor, bCursor));
                bCursor += 1;
              }
            } else {
              aCursor += 1;
              bCursor += 1;
              for (var m = 0; m < rotated.length; m++) {
                rebuilt.push(makeOp('del', rotated[m].text, aCursor, bCursor));
                aCursor += 1;
              }
            }
            result.splice.apply(result, [i, j - i + 1].concat(rebuilt));
            continue; // same i: the block may slide further
          }
        }
      }
      i = j;
    }
    return result;
  }

  function normalizeOps(ops, aItems, bItems, opts) {
    opts = opts || {};
    var out = groupChangeBlocks(ops);
    if (opts.slideBoundaries) {
      out = slideChangeBlocks(out, aItems || [], bItems || [], opts);
      out = groupChangeBlocks(out);
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Myers O(ND) core                                                    */
  /* ------------------------------------------------------------------ */

  /* Diff a[aLo..aHi) against b[bLo..bHi) (keys ka/kb decide equality)
   * appending ops to `out`. Caller guarantees the range is non-trivial
   * (not both empty); one-side-empty ranges short-circuit here. */
  function myersRange(a, b, ka, kb, aLo, aHi, bLo, bHi, out) {
    var n = aHi - aLo;
    var m = bHi - bLo;
    var i;
    if (n === 0) {
      for (i = 0; i < m; i++) {
        out.push(makeOp('add', b[bLo + i], aLo, bLo + i));
      }
      return;
    }
    if (m === 0) {
      for (i = 0; i < n; i++) {
        out.push(makeOp('del', a[aLo + i], aLo + i, bLo));
      }
      return;
    }
    var max = n + m;
    var offset = max;
    var v = new Int32Array(2 * max + 1);
    var trace = [];
    var foundD = -1;
    for (var d = 0; d <= max; d++) {
      trace.push(v.slice());
      for (var k = -d; k <= d; k += 2) {
        var x;
        if (k === -d || (k !== d && v[k - 1 + offset] < v[k + 1 + offset])) {
          x = v[k + 1 + offset];       // move down: insertion into a
        } else {
          x = v[k - 1 + offset] + 1;   // move right: deletion from a
        }
        var y = x - k;
        var startX = x;
        var startY = y;
        while (x < n && y < m && ka[aLo + x] === kb[bLo + y]) {
          x++;
          y++;
        }
        v[k + offset] = x;
        if (x >= n && y >= m) {
          foundD = d;
          break;
        }
        void startX;
        void startY;
      }
      if (foundD !== -1) break;
    }
    // Backtrack through the recorded V arrays from (n, m) to (0, 0).
    var reversed = [];
    var cx = n;
    var cy = m;
    for (var bd = trace.length - 1; bd >= 0; bd--) {
      var vv = trace[bd];
      var bk = cx - cy;
      var prevK;
      if (bk === -bd || (bk !== bd && vv[bk - 1 + offset] < vv[bk + 1 + offset])) {
        prevK = bk + 1;
      } else {
        prevK = bk - 1;
      }
      var prevX = vv[prevK + offset];
      var prevY = prevX - prevK;
      while (cx > prevX && cy > prevY) {
        reversed.push(makeOp('same', a[aLo + cx - 1],
          aLo + cx - 1, bLo + cy - 1));
        cx--;
        cy--;
      }
      if (bd === 0) break;
      if (cx === prevX) {
        reversed.push(makeOp('add', b[bLo + cy - 1], aLo + cx, bLo + cy - 1));
        cy--;
      } else {
        reversed.push(makeOp('del', a[aLo + cx - 1], aLo + cx - 1, bLo + cy));
        cx--;
      }
    }
    for (i = reversed.length - 1; i >= 0; i--) out.push(reversed[i]);
  }

  /* ------------------------------------------------------------------ */
  /* Patience diff                                                       */
  /* ------------------------------------------------------------------ */

  /* Longest strictly increasing subsequence of `values`, returned as the
   * list of positions (indices into values) that form it. Patience
   * sorting with predecessor links: O(n log n). */
  function lisPositions(values) {
    var n = values.length;
    if (n === 0) return [];
    var tails = [];       // tails[l] = position of smallest tail of an IS of length l+1
    var prev = new Int32Array(n).fill(-1);
    for (var i = 0; i < n; i++) {
      var lo = 0;
      var hi = tails.length;
      while (lo < hi) {
        var mid = (lo + hi) >> 1;
        if (values[tails[mid]] < values[i]) lo = mid + 1;
        else hi = mid;
      }
      if (lo > 0) prev[i] = tails[lo - 1];
      if (lo === tails.length) tails.push(i);
      else tails[lo] = i;
    }
    var result = [];
    var cursor = tails[tails.length - 1];
    while (cursor !== -1) {
      result.push(cursor);
      cursor = prev[cursor];
    }
    result.reverse();
    return result;
  }

  function patienceRange(a, b, ka, kb, aLo, aHi, bLo, bHi, out, depth) {
    // Trim common prefix/suffix inside every recursion level: anchors
    // alone would miss long unchanged runs at the edges.
    while (aLo < aHi && bLo < bHi && ka[aLo] === kb[bLo]) {
      out.push(makeOp('same', a[aLo], aLo, bLo));
      aLo++;
      bLo++;
    }
    var suffix = [];
    while (aHi > aLo && bHi > bLo && ka[aHi - 1] === kb[bHi - 1]) {
      aHi--;
      bHi--;
      suffix.push(makeOp('same', a[aHi], aHi, bHi));
    }
    patienceMiddle(a, b, ka, kb, aLo, aHi, bLo, bHi, out, depth);
    for (var i = suffix.length - 1; i >= 0; i--) out.push(suffix[i]);
  }

  function patienceMiddle(a, b, ka, kb, aLo, aHi, bLo, bHi, out, depth) {
    if (aLo >= aHi || bLo >= bHi || depth > 200) {
      myersRange(a, b, ka, kb, aLo, aHi, bLo, bHi, out);
      return;
    }
    var aCounts = new Map();
    var bCounts = new Map();
    var i;
    for (i = aLo; i < aHi; i++) {
      var ea = aCounts.get(ka[i]);
      if (ea) ea.count++;
      else aCounts.set(ka[i], { count: 1, index: i });
    }
    for (i = bLo; i < bHi; i++) {
      var eb = bCounts.get(kb[i]);
      if (eb) eb.count++;
      else bCounts.set(kb[i], { count: 1, index: i });
    }
    var anchors = [];
    aCounts.forEach(function (entry, key) {
      if (entry.count !== 1) return;
      var other = bCounts.get(key);
      if (other && other.count === 1) {
        anchors.push({ aIndex: entry.index, bIndex: other.index });
      }
    });
    if (anchors.length === 0) {
      // No unique common lines: patience has nothing to anchor on.
      myersRange(a, b, ka, kb, aLo, aHi, bLo, bHi, out);
      return;
    }
    anchors.sort(function (p, q) { return p.aIndex - q.aIndex; });
    var bSequence = anchors.map(function (anchor) { return anchor.bIndex; });
    var chosen = lisPositions(bSequence).map(function (pos) {
      return anchors[pos];
    });
    var aCursor = aLo;
    var bCursor = bLo;
    for (i = 0; i < chosen.length; i++) {
      var anchor = chosen[i];
      patienceRange(a, b, ka, kb, aCursor, anchor.aIndex,
        bCursor, anchor.bIndex, out, depth + 1);
      out.push(makeOp('same', a[anchor.aIndex], anchor.aIndex, anchor.bIndex));
      aCursor = anchor.aIndex + 1;
      bCursor = anchor.bIndex + 1;
    }
    patienceRange(a, b, ka, kb, aCursor, aHi, bCursor, bHi, out, depth + 1);
  }

  /* ------------------------------------------------------------------ */
  /* Histogram diff                                                      */
  /* ------------------------------------------------------------------ */

  /* Split on the common element with the lowest occurrence count (the
   * rarest shared line is the most informative anchor), expand to the
   * longest contiguous match around the best occurrence pair, recurse.
   * Falls back to delete-all/add-all when nothing is shared. */
  function histogramRange(a, b, ka, kb, aLo, aHi, bLo, bHi, out, depth) {
    while (aLo < aHi && bLo < bHi && ka[aLo] === kb[bLo]) {
      out.push(makeOp('same', a[aLo], aLo, bLo));
      aLo++;
      bLo++;
    }
    var suffix = [];
    while (aHi > aLo && bHi > bLo && ka[aHi - 1] === kb[bHi - 1]) {
      aHi--;
      bHi--;
      suffix.push(makeOp('same', a[aHi], aHi, bHi));
    }
    histogramMiddle(a, b, ka, kb, aLo, aHi, bLo, bHi, out, depth);
    for (var i = suffix.length - 1; i >= 0; i--) out.push(suffix[i]);
  }

  function histogramMiddle(a, b, ka, kb, aLo, aHi, bLo, bHi, out, depth) {
    var i;
    if (aLo >= aHi || bLo >= bHi || depth > 400) {
      myersRange(a, b, ka, kb, aLo, aHi, bLo, bHi, out);
      return;
    }
    var aOcc = new Map();
    var bOcc = new Map();
    for (i = aLo; i < aHi; i++) {
      if (!aOcc.has(ka[i])) aOcc.set(ka[i], []);
      aOcc.get(ka[i]).push(i);
    }
    for (i = bLo; i < bHi; i++) {
      if (!bOcc.has(kb[i])) bOcc.set(kb[i], []);
      bOcc.get(kb[i]).push(i);
    }
    var bestKey = null;
    var bestScore = Infinity;
    aOcc.forEach(function (aList, key) {
      var bList = bOcc.get(key);
      if (!bList) return;
      // git scores by the larger side's count; ties go to the smaller
      // total, then to whichever appears first in a.
      var score = Math.max(aList.length, bList.length) * 1000000 +
        (aList.length + bList.length) * 1000 + aList[0];
      if (score < bestScore) {
        bestScore = score;
        bestKey = key;
      }
    });
    if (bestKey === null) {
      for (i = aLo; i < aHi; i++) out.push(makeOp('del', a[i], i, bLo));
      for (i = bLo; i < bHi; i++) out.push(makeOp('add', b[i], aHi, i));
      return;
    }
    // Among occurrence pairs of the chosen element, keep the pair whose
    // contiguous matching run (expanded both ways) is longest.
    var aList = aOcc.get(bestKey);
    var bList = bOcc.get(bestKey);
    var best = null;
    for (var ai = 0; ai < aList.length; ai++) {
      for (var bi = 0; bi < bList.length; bi++) {
        var aStart = aList[ai];
        var bStart = bList[bi];
        var aEnd = aStart + 1;
        var bEnd = bStart + 1;
        while (aStart > aLo && bStart > bLo &&
               ka[aStart - 1] === kb[bStart - 1]) {
          aStart--;
          bStart--;
        }
        while (aEnd < aHi && bEnd < bHi && ka[aEnd] === kb[bEnd]) {
          aEnd++;
          bEnd++;
        }
        var length = aEnd - aStart;
        if (!best || length > best.length ||
            (length === best.length && aStart < best.aStart)) {
          best = { aStart: aStart, bStart: bStart, aEnd: aEnd, bEnd: bEnd, length: length };
        }
      }
    }
    histogramRange(a, b, ka, kb, aLo, best.aStart, bLo, best.bStart, out, depth + 1);
    for (i = 0; i < best.length; i++) {
      out.push(makeOp('same', a[best.aStart + i],
        best.aStart + i, best.bStart + i));
    }
    histogramRange(a, b, ka, kb, best.aEnd, aHi, best.bEnd, bHi, out, depth + 1);
  }

  /* ------------------------------------------------------------------ */
  /* Generic array diff (the engine under every public diff)             */
  /* ------------------------------------------------------------------ */

  /* diffArrays(a, b, opts) -> ops
   * opts.algorithm: 'myers' (default) | 'patience' | 'histogram'
   * opts.keyFn / ignoreWhitespace / ignoreCase / ignoreBlankLines:
   *   equality customization (see makeKeyFn).
   * opts.slideBoundaries: slide pure insert/delete blocks downward.
   * Large inputs: Myers trace memory grows with the edit distance, so
   * when the trimmed middle is very large and the caller did not pin an
   * algorithm explicitly, patience anchors keep the search tractable.
   * opts.forceMyers disables that safety valve. */
  function diffArrays(aInput, bInput, opts) {
    opts = opts || {};
    var a = isArray(aInput) ? aInput : [];
    var b = isArray(bInput) ? bInput : [];
    var keyFn = makeKeyFn(opts);
    var ka = keysOf(a, keyFn);
    var kb = keysOf(b, keyFn);
    var ops = [];
    var aLo = 0;
    var bLo = 0;
    var aHi = a.length;
    var bHi = b.length;
    while (aLo < aHi && bLo < bHi && ka[aLo] === kb[bLo]) {
      ops.push(makeOp('same', a[aLo], aLo, bLo));
      aLo++;
      bLo++;
    }
    var suffix = [];
    while (aHi > aLo && bHi > bLo && ka[aHi - 1] === kb[bHi - 1]) {
      aHi--;
      bHi--;
      suffix.push(makeOp('same', a[aHi], aHi, bHi));
    }
    var algorithm = opts.algorithm || 'myers';
    var middleSize = (aHi - aLo) + (bHi - bLo);
    if (algorithm === 'myers' && !opts.algorithm && !opts.forceMyers &&
        middleSize > 6000) {
      algorithm = 'patience';
    }
    if (aLo < aHi || bLo < bHi) {
      if (algorithm === 'patience') {
        patienceRange(a, b, ka, kb, aLo, aHi, bLo, bHi, ops, 0);
      } else if (algorithm === 'histogram') {
        histogramRange(a, b, ka, kb, aLo, aHi, bLo, bHi, ops, 0);
      } else if (algorithm === 'myers') {
        myersRange(a, b, ka, kb, aLo, aHi, bLo, bHi, ops);
      } else {
        throw new Error('KOS.data.diff: unknown algorithm "' + algorithm +
          '" (expected myers, patience or histogram)');
      }
    }
    for (var i = suffix.length - 1; i >= 0; i--) ops.push(suffix[i]);
    return normalizeOps(ops, a, b, opts);
  }

  /* Line-level diff of two texts (arrays of lines also accepted).
   * CRLF/CR are normalized away by splitLines unless
   * opts.normalizeEol === false. Trailing-newline-only differences do
   * not appear as ops (both sides split to the same lines); use
   * splitLinesInfo / unifiedDiff to surface them. */
  function diffLines(aText, bText, opts) {
    opts = opts || {};
    var a = asLines(aText, opts);
    var b = asLines(bText, opts);
    return diffArrays(a, b, opts);
  }

  /* Word-level diff for inline highlighting. Adjacent same-type tokens
   * are coalesced, and opts.semantic (default true) absorbs tiny
   * unchanged islands between edits. */
  function diffWords(aText, bText, opts) {
    opts = opts || {};
    var a = tokenizeWords(toText(aText));
    var b = tokenizeWords(toText(bText));
    var ops = diffArrays(a, b, opts);
    ops = coalesceOps(ops);
    if (opts.semantic !== false) ops = semanticCleanup(ops, opts);
    return coalesceOps(ops);
  }

  function diffChars(aText, bText, opts) {
    opts = opts || {};
    var a = tokenizeChars(toText(aText), opts);
    var b = tokenizeChars(toText(bText), opts);
    var ops = diffArrays(a, b, opts);
    ops = coalesceOps(ops);
    if (opts.semantic) ops = semanticCleanup(ops, opts);
    return coalesceOps(ops);
  }

  function diffSentences(aText, bText, opts) {
    opts = opts || {};
    var a = tokenizeSentences(toText(aText));
    var b = tokenizeSentences(toText(bText));
    return coalesceOps(diffArrays(a, b, opts));
  }

  /* Reconstruct one side from ops: applyOps(ops, 'a'|'b') returns the
   * line/token array of that side. reconstructText joins with '\n'. */
  function applyOps(ops, side) {
    var out = [];
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i];
      if (op.type === 'same') out.push(op.text);
      else if (op.type === 'del' && side === 'a') out.push(op.text);
      else if (op.type === 'add' && side === 'b') out.push(op.text);
    }
    return out;
  }

  function reconstructText(ops, side, opts) {
    opts = opts || {};
    var items = applyOps(ops, side || 'b');
    if (opts.joiner !== undefined) return items.join(opts.joiner);
    return joinLines(items, opts);
  }

  /* Verify ops really transform a into b. Returns {ok, errors:[...]}
   * instead of throwing, so test suites and the VCS can report every
   * inconsistency at once. */
  function validateOps(ops, aInput, bInput, opts) {
    opts = opts || {};
    var a = isArray(aInput) ? aInput : asLines(aInput, opts);
    var b = isArray(bInput) ? bInput : asLines(bInput, opts);
    var errors = [];
    var aCursor = 0;
    var bCursor = 0;
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i];
      if (op.type === 'same') {
        if (op.aIndex !== aCursor) {
          errors.push('op ' + i + ': same aIndex ' + op.aIndex +
            ' != cursor ' + aCursor);
        }
        if (op.bIndex !== bCursor) {
          errors.push('op ' + i + ': same bIndex ' + op.bIndex +
            ' != cursor ' + bCursor);
        }
        aCursor++;
        bCursor++;
      } else if (op.type === 'del') {
        if (op.aIndex !== aCursor) {
          errors.push('op ' + i + ': del aIndex ' + op.aIndex +
            ' != cursor ' + aCursor);
        }
        aCursor++;
      } else if (op.type === 'add') {
        if (op.bIndex !== bCursor) {
          errors.push('op ' + i + ': add bIndex ' + op.bIndex +
            ' != cursor ' + bCursor);
        }
        bCursor++;
      } else {
        errors.push('op ' + i + ': unknown type "' + op.type + '"');
      }
    }
    if (aCursor !== a.length) {
      errors.push('ops consume ' + aCursor + ' of ' + a.length + ' a items');
    }
    if (bCursor !== b.length) {
      errors.push('ops consume ' + bCursor + ' of ' + b.length + ' b items');
    }
    if (!arraysEqual(applyOps(ops, 'a'), a)) {
      errors.push('reconstructed a side does not match input a');
    }
    if (!arraysEqual(applyOps(ops, 'b'), b)) {
      errors.push('reconstructed b side does not match input b');
    }
    return { ok: errors.length === 0, errors: errors };
  }

  function invertOps(ops) {
    return ops.map(function (op) {
      var type = op.type === 'add' ? 'del' : (op.type === 'del' ? 'add' : 'same');
      return makeOp(type, op.text, op.bIndex, op.aIndex);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Statistics, similarity, edit distance                               */
  /* ------------------------------------------------------------------ */

  function stats(ops) {
    var added = 0;
    var deleted = 0;
    var unchanged = 0;
    var addedChars = 0;
    var deletedChars = 0;
    var blocks = 0;
    var inBlock = false;
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i];
      if (op.type === 'add') {
        added++;
        addedChars += String(op.text).length;
        if (!inBlock) { blocks++; inBlock = true; }
      } else if (op.type === 'del') {
        deleted++;
        deletedChars += String(op.text).length;
        if (!inBlock) { blocks++; inBlock = true; }
      } else {
        unchanged++;
        inBlock = false;
      }
    }
    var moves = detectMoves(ops, { minLines: 2 });
    var movedLines = 0;
    for (var m = 0; m < moves.length; m++) movedLines += moves[m].lineCount;
    return {
      added: added,
      deleted: deleted,
      unchanged: unchanged,
      total: ops.length,
      churn: added + deleted,
      addedChars: addedChars,
      deletedChars: deletedChars,
      changeBlocks: blocks,
      movedBlocks: moves.length,
      movedLines: movedLines
    };
  }

  function diffStats(aText, bText, opts) {
    opts = opts || {};
    var a = asLines(aText, opts);
    var b = asLines(bText, opts);
    var ops = diffArrays(a, b, opts);
    var result = stats(ops);
    result.linesA = a.length;
    result.linesB = b.length;
    result.similarity = similarity(aText, bText, opts);
    result.hunks = groupIntoHunks(ops, opts.context === undefined ? 3 : opts.context).length;
    result.identical = result.churn === 0 &&
      hasTrailingNewline(toText(aText)) === hasTrailingNewline(toText(bText));
    return result;
  }

  /* Similarity in [0, 1]. Multi-line texts compare by lines, single-line
   * texts by characters, using the Dice coefficient over the unchanged
   * portion: 2*unchanged / (lenA + lenB). Identical inputs (including
   * two empty strings) score 1; one empty side scores 0. */
  function similarity(aText, bText, opts) {
    opts = opts || {};
    var aStr = toText(aText);
    var bStr = toText(bText);
    if (aStr === bStr) return 1;
    if (aStr === '' || bStr === '') return 0;
    var multiline = aStr.indexOf('\n') !== -1 || bStr.indexOf('\n') !== -1;
    var ops;
    var lenA;
    var lenB;
    if (multiline || opts.byLines) {
      var aLines = splitLines(aStr);
      var bLines = splitLines(bStr);
      ops = diffArrays(aLines, bLines, opts);
      lenA = aLines.length;
      lenB = bLines.length;
    } else {
      var aChars = tokenizeChars(aStr, opts);
      var bChars = tokenizeChars(bStr, opts);
      ops = diffArrays(aChars, bChars, opts);
      lenA = aChars.length;
      lenB = bChars.length;
    }
    if (lenA + lenB === 0) return 1;
    var unchanged = 0;
    for (var i = 0; i < ops.length; i++) {
      if (ops[i].type === 'same') unchanged++;
    }
    return (2 * unchanged) / (lenA + lenB);
  }

  /* Character-trigram Dice similarity: order-insensitive, good for
   * "did this file move / is this a near-duplicate" heuristics in the
   * VCS rename detection. */
  function trigramSimilarity(aText, bText) {
    function trigrams(s) {
      var normalized = '  ' + toText(s).toLowerCase().replace(/\s+/g, ' ') + ' ';
      var set = new Map();
      for (var i = 0; i + 3 <= normalized.length; i++) {
        var tri = normalized.slice(i, i + 3);
        set.set(tri, (set.get(tri) || 0) + 1);
      }
      return set;
    }
    var a = trigrams(aText);
    var b = trigrams(bText);
    if (a.size === 0 && b.size === 0) return 1;
    if (a.size === 0 || b.size === 0) return 0;
    var shared = 0;
    var totalA = 0;
    var totalB = 0;
    a.forEach(function (count, tri) {
      totalA += count;
      shared += Math.min(count, b.get(tri) || 0);
    });
    b.forEach(function (count) { totalB += count; });
    return (2 * shared) / (totalA + totalB);
  }

  /* Levenshtein edit distance over code points, two-row DP.
   * opts.transpositions enables optimal-string-alignment Damerau
   * behaviour (adjacent swap costs 1). opts.maxDistance bails out
   * early returning maxDistance + 1 once the answer must exceed it,
   * which keeps fuzzy filename matching cheap. */
  function levenshtein(aText, bText, opts) {
    opts = opts || {};
    var a = Array.from(toText(aText));
    var b = Array.from(toText(bText));
    var maxDistance = opts.maxDistance === undefined ? Infinity : opts.maxDistance;
    if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;
    if (a.length === 0) return b.length;
    if (b.length === 0) return a.length;
    var prevPrev = null;
    var prev = new Array(b.length + 1);
    var curr = new Array(b.length + 1);
    var i;
    var j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      curr[0] = i;
      var rowMin = curr[0];
      for (j = 1; j <= b.length; j++) {
        var cost = a[i - 1] === b[j - 1] ? 0 : 1;
        var best = Math.min(
          prev[j] + 1,          // delete
          curr[j - 1] + 1,      // insert
          prev[j - 1] + cost    // substitute / match
        );
        if (opts.transpositions && prevPrev && i > 1 && j > 1 &&
            a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          best = Math.min(best, prevPrev[j - 2] + 1);
        }
        curr[j] = best;
        if (best < rowMin) rowMin = best;
      }
      if (rowMin > maxDistance) return maxDistance + 1;
      prevPrev = prev;
      prev = curr;
      curr = new Array(b.length + 1);
    }
    return prev[b.length];
  }

  /* Longest common subsequence (the actual sequence, not just its
   * length) via full DP table. Guarded: refuses inputs whose table
   * would exceed opts.maxCells (default 4M) by throwing, since the
   * diff functions are the right tool at that scale. */
  function longestCommonSubsequence(aInput, bInput, opts) {
    opts = opts || {};
    var a = isArray(aInput) ? aInput : tokenizeChars(toText(aInput), opts);
    var b = isArray(bInput) ? bInput : tokenizeChars(toText(bInput), opts);
    var maxCells = opts.maxCells || 4000000;
    if ((a.length + 1) * (b.length + 1) > maxCells) {
      throw new Error('KOS.data.diff: LCS input too large (' +
        a.length + ' x ' + b.length + '); use diffLines instead');
    }
    var width = b.length + 1;
    var table = new Int32Array((a.length + 1) * width);
    var i;
    var j;
    for (i = a.length - 1; i >= 0; i--) {
      for (j = b.length - 1; j >= 0; j--) {
        table[i * width + j] = a[i] === b[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    var result = [];
    i = 0;
    j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        result.push(a[i]);
        i++;
        j++;
      } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
        i++;
      } else {
        j++;
      }
    }
    return isArray(aInput) ? result : result.join('');
  }

  /* Detect moved blocks: a deleted run of lines that reappears verbatim
   * as an added run elsewhere. Exact whole-block matches first (longest
   * wins), then window matches of at least opts.minLines lines inside
   * larger blocks. Returns [{lines, text, fromIndex, toIndex,
   * lineCount}] where fromIndex is the a-side start and toIndex the
   * b-side start. */
  function detectMoves(ops, opts) {
    opts = opts || {};
    var minLines = Math.max(1, opts.minLines || 1);
    var delBlocks = [];
    var addBlocks = [];
    var i = 0;
    while (i < ops.length) {
      if (ops[i].type === 'same') { i++; continue; }
      var dels = [];
      var adds = [];
      while (i < ops.length && ops[i].type !== 'same') {
        if (ops[i].type === 'del') dels.push(ops[i]);
        else adds.push(ops[i]);
        i++;
      }
      if (dels.length) {
        delBlocks.push({
          lines: dels.map(function (op) { return op.text; }),
          start: dels[0].aIndex,
          used: new Array(dels.length).fill(false)
        });
      }
      if (adds.length) {
        addBlocks.push({
          lines: adds.map(function (op) { return op.text; }),
          start: adds[0].bIndex,
          used: new Array(adds.length).fill(false)
        });
      }
    }
    var moves = [];
    // Candidate windows: every maximal exact match between an unused
    // deleted window and an unused added window, found by hashing
    // minLines-sized windows of the added side.
    var windowIndex = new Map();
    addBlocks.forEach(function (block, blockIdx) {
      for (var s = 0; s + minLines <= block.lines.length; s++) {
        var key = block.lines.slice(s, s + minLines).join('\u0000');
        if (!windowIndex.has(key)) windowIndex.set(key, []);
        windowIndex.get(key).push({ blockIdx: blockIdx, start: s });
      }
    });
    var candidates = [];
    delBlocks.forEach(function (block, blockIdx) {
      for (var s = 0; s + minLines <= block.lines.length; s++) {
        var key = block.lines.slice(s, s + minLines).join('\u0000');
        var hits = windowIndex.get(key) || [];
        hits.forEach(function (hit) {
          var addBlock = addBlocks[hit.blockIdx];
          var length = minLines;
          while (s + length < block.lines.length &&
                 hit.start + length < addBlock.lines.length &&
                 block.lines[s + length] === addBlock.lines[hit.start + length]) {
            length++;
          }
          candidates.push({
            delBlock: blockIdx, delStart: s,
            addBlock: hit.blockIdx, addStart: hit.start,
            length: length
          });
        });
      }
    });
    candidates.sort(function (p, q) { return q.length - p.length; });
    candidates.forEach(function (cand) {
      var delBlock = delBlocks[cand.delBlock];
      var addBlock = addBlocks[cand.addBlock];
      var t;
      for (t = 0; t < cand.length; t++) {
        if (delBlock.used[cand.delStart + t] ||
            addBlock.used[cand.addStart + t]) return;
      }
      // A "move" whose source and destination overlap in place is just
      // an unchanged region the diff chose to rewrite; skip it.
      if (delBlock.start + cand.delStart === addBlock.start + cand.addStart) return;
      for (t = 0; t < cand.length; t++) {
        delBlock.used[cand.delStart + t] = true;
        addBlock.used[cand.addStart + t] = true;
      }
      var lines = delBlock.lines.slice(cand.delStart, cand.delStart + cand.length);
      moves.push({
        lines: lines,
        text: lines.join('\n'),
        fromIndex: delBlock.start + cand.delStart,
        toIndex: addBlock.start + cand.addStart,
        lineCount: cand.length
      });
    });
    moves.sort(function (p, q) { return p.fromIndex - q.fromIndex; });
    return moves;
  }

  /* ------------------------------------------------------------------ */
  /* Hunk grouping                                                       */
  /* ------------------------------------------------------------------ */

  /* Group ops into hunks with `context` unchanged lines around each
   * change; changes closer than 2*context merge into one hunk.
   * context may be Infinity for a single whole-file hunk.
   * Returns [{aStart, aCount, bStart, bCount, ops}] with 0-based starts
   * (unified formatting converts to the 1-based convention). */
  function groupIntoHunks(ops, context) {
    var ctx = context === undefined ? 3 : context;
    if (ctx === Infinity) {
      if (!ops.some(function (op) { return op.type !== 'same'; })) return [];
      return [hunkFromOps(ops)];
    }
    ctx = Math.max(0, Math.floor(ctx));
    var changeIdx = [];
    for (var i = 0; i < ops.length; i++) {
      if (ops[i].type !== 'same') changeIdx.push(i);
    }
    if (changeIdx.length === 0) return [];
    var hunks = [];
    var start = Math.max(0, changeIdx[0] - ctx);
    var lastChange = changeIdx[0];
    for (var c = 1; c < changeIdx.length; c++) {
      var idx = changeIdx[c];
      if (idx - lastChange - 1 > 2 * ctx) {
        var end = Math.min(ops.length, lastChange + ctx + 1);
        hunks.push(hunkFromOps(ops.slice(start, end)));
        start = Math.max(0, idx - ctx);
      }
      lastChange = idx;
    }
    hunks.push(hunkFromOps(ops.slice(start,
      Math.min(ops.length, lastChange + ctx + 1))));
    return hunks;
  }

  function hunkFromOps(ops) {
    var aStart = null;
    var bStart = null;
    var aCount = 0;
    var bCount = 0;
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i];
      if (op.type !== 'add') {
        if (aStart === null) aStart = op.aIndex;
        aCount++;
      }
      if (op.type !== 'del') {
        if (bStart === null) bStart = op.bIndex;
        bCount++;
      }
      if (aStart === null && op.type === 'add') aStart = op.aIndex;
      if (bStart === null && op.type === 'del') bStart = op.bIndex;
    }
    return {
      aStart: aStart === null ? 0 : aStart,
      aCount: aCount,
      bStart: bStart === null ? 0 : bStart,
      bCount: bCount,
      ops: ops
    };
  }

  /* Unified range notation: a zero-count range names the line *before*
   * the hunk (so inserting at the top of an empty file is -0,0), and a
   * count of 1 is written without ",1". */
  function formatRange(start0, count) {
    var start = count === 0 ? start0 : start0 + 1;
    if (count === 1) return String(start);
    return start + ',' + count;
  }

  function formatHunkHeader(hunk, functionContext) {
    var header = '@@ -' + formatRange(hunk.aStart, hunk.aCount) +
      ' +' + formatRange(hunk.bStart, hunk.bCount) + ' @@';
    if (functionContext) header += ' ' + functionContext;
    return header;
  }

  /* ------------------------------------------------------------------ */
  /* Unified diff generation                                             */
  /* ------------------------------------------------------------------ */

  /* unifiedDiff(aText, bText, opts) -> string
   * opts: context=3, fromFile='a', toFile='b', fromTimestamp,
   *       toTimestamp, algorithm, ignoreWhitespace, ignoreCase,
   *       ignoreBlankLines, functionContext (string, or true to use the
   *       nearest preceding line that looks like a declaration),
   *       alwaysHeader (emit ---/+++ even when identical; default
   *       returns '' for identical inputs, like git).
   * A missing trailing newline on either side is reported with the
   * conventional "\ No newline at end of file" marker. When the only
   * difference is the trailing newline, the last line is shown as a
   * delete/add pair so the patch still applies. */
  function unifiedDiff(aText, bText, opts) {
    opts = opts || {};
    var aStr = toText(aText);
    var bStr = toText(bText);
    var aInfo = splitLinesInfo(aStr);
    var bInfo = splitLinesInfo(bStr);
    var ops = diffArrays(aInfo.lines, bInfo.lines, opts);
    var hasChanges = ops.some(function (op) { return op.type !== 'same'; });
    // A 'same' op for the last line of a side that lacks a trailing
    // newline cannot carry the "\ No newline" marker unless it is also
    // the last line of the other side in the same state: unified format
    // would otherwise claim the line is unterminated in both files.
    // Rewrite such an op as del+add (git does the same), which also
    // covers the trailing-newline-only difference.
    for (var r = 0; r < ops.length; r++) {
      var candidate = ops[r];
      if (candidate.type !== 'same') continue;
      var lastOfA = candidate.aIndex === aInfo.lines.length - 1;
      var lastOfB = candidate.bIndex === bInfo.lines.length - 1;
      var aUnterminated = lastOfA && !aInfo.trailingNewline;
      var bUnterminated = lastOfB && !bInfo.trailingNewline;
      var bothUnterminated = aUnterminated && bUnterminated;
      if ((aUnterminated || bUnterminated) && !bothUnterminated &&
          (lastOfA !== lastOfB ||
            aInfo.trailingNewline !== bInfo.trailingNewline)) {
        ops = ops.slice(0, r).concat([
          makeOp('del', candidate.text, candidate.aIndex, candidate.bIndex),
          makeOp('add', candidate.text, candidate.aIndex + 1, candidate.bIndex)
        ], ops.slice(r + 1));
        hasChanges = true;
        break;
      }
    }
    var fromFile = opts.fromFile === undefined ? 'a' : opts.fromFile;
    var toFile = opts.toFile === undefined ? 'b' : opts.toFile;
    if (!hasChanges && !opts.alwaysHeader) return '';
    var out = [];
    out.push('--- ' + fromFile +
      (opts.fromTimestamp ? '\t' + opts.fromTimestamp : ''));
    out.push('+++ ' + toFile +
      (opts.toTimestamp ? '\t' + opts.toTimestamp : ''));
    var context = opts.context === undefined ? 3 : opts.context;
    var hunks = groupIntoHunks(ops, context);
    for (var h = 0; h < hunks.length; h++) {
      var hunk = hunks[h];
      var fnCtx = '';
      if (typeof opts.functionContext === 'string') {
        fnCtx = opts.functionContext;
      } else if (opts.functionContext === true) {
        // Search above the first changed line (not merely above the
        // hunk), so a declaration inside the leading context counts.
        var firstChange = hunk.aStart;
        for (var fc = 0; fc < hunk.ops.length; fc++) {
          if (hunk.ops[fc].type !== 'same') {
            firstChange = hunk.ops[fc].aIndex;
            break;
          }
        }
        fnCtx = findFunctionContext(aInfo.lines, firstChange);
      }
      out.push(formatHunkHeader(hunk, fnCtx));
      for (var i = 0; i < hunk.ops.length; i++) {
        var op = hunk.ops[i];
        var sign = op.type === 'add' ? '+' : (op.type === 'del' ? '-' : ' ');
        out.push(sign + op.text);
        var isLastA = op.type !== 'add' &&
          op.aIndex === aInfo.lines.length - 1 && !aInfo.trailingNewline;
        var isLastB = op.type !== 'del' &&
          op.bIndex === bInfo.lines.length - 1 && !bInfo.trailingNewline;
        if ((op.type === 'del' && isLastA) ||
            (op.type === 'add' && isLastB) ||
            (op.type === 'same' && isLastA && isLastB)) {
          out.push('\\ No newline at end of file');
        }
      }
    }
    return out.join('\n') + '\n';
  }

  var FUNCTION_CONTEXT_RE =
    /^\s*(function\s+\w+|class\s+\w+|def\s+\w+|[\w$]+\s*[:=]\s*function|[\w$]+\s*\([^)]*\)\s*\{|#{1,6}\s+\S)/;

  function findFunctionContext(lines, beforeIndex) {
    for (var i = Math.min(beforeIndex, lines.length) - 1; i >= 0; i--) {
      if (FUNCTION_CONTEXT_RE.test(lines[i])) {
        var text = lines[i].trim();
        return text.length > 80 ? text.slice(0, 77) + '...' : text;
      }
    }
    return '';
  }

  /* Build a unified patch directly from ops (e.g. ops produced by a
   * word-level or custom-key diff). aLines/bLines supply the trailing
   * newline facts; without them both sides are assumed terminated. */
  function opsToUnified(ops, opts) {
    opts = opts || {};
    var aText = reconstructText(ops, 'a', {
      trailingNewline: opts.aTrailingNewline !== false
    });
    var bText = reconstructText(ops, 'b', {
      trailingNewline: opts.bTrailingNewline !== false
    });
    // Re-diffing reconstructed text would lose custom equality keys, so
    // format the supplied ops directly instead.
    var fromFile = opts.fromFile === undefined ? 'a' : opts.fromFile;
    var toFile = opts.toFile === undefined ? 'b' : opts.toFile;
    var hasChanges = ops.some(function (op) { return op.type !== 'same'; });
    if (!hasChanges && !opts.alwaysHeader) return '';
    void aText;
    void bText;
    var out = ['--- ' + fromFile, '+++ ' + toFile];
    var hunks = groupIntoHunks(ops, opts.context === undefined ? 3 : opts.context);
    hunks.forEach(function (hunk) {
      out.push(formatHunkHeader(hunk, opts.functionContext || ''));
      hunk.ops.forEach(function (op) {
        var sign = op.type === 'add' ? '+' : (op.type === 'del' ? '-' : ' ');
        out.push(sign + op.text);
      });
    });
    return out.join('\n') + '\n';
  }

  /* ------------------------------------------------------------------ */
  /* HTML rendering (pure strings; caller inserts into the DOM)          */
  /* ------------------------------------------------------------------ */

  /* renderOpsHTML(ops, opts) -> HTML string
   * Line mode (default): one <div class="diff-line diff-add|diff-del|
   * diff-same" data-diff="add|del|same"> per op, with sign and optional
   * line-number gutters (opts.lineNumbers). Word/char ops should pass
   * opts.inline=true, producing <ins>/<del>/<span> runs suitable for
   * embedding in a paragraph. All text is escaped. */
  function renderOpsHTML(ops, opts) {
    opts = opts || {};
    if (opts.inline) return renderInlineOpsHTML(ops, opts);
    var parts = [];
    if (opts.wrap !== false) {
      parts.push('<div class="diff' +
        (opts.className ? ' ' + escapeAttr(opts.className) : '') + '">');
    }
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i];
      var sign = op.type === 'add' ? '+' : (op.type === 'del' ? '-' : ' ');
      var label = op.type === 'add' ? '新增' :
        (op.type === 'del' ? '刪除' : '未變更');
      parts.push('<div class="diff-line diff-' + op.type +
        '" data-diff="' + op.type + '" aria-label="' + label + '">');
      if (opts.lineNumbers) {
        parts.push('<span class="diff-lineno diff-lineno-a">' +
          (op.type === 'add' ? '' : String(op.aIndex + 1)) + '</span>');
        parts.push('<span class="diff-lineno diff-lineno-b">' +
          (op.type === 'del' ? '' : String(op.bIndex + 1)) + '</span>');
      }
      parts.push('<span class="diff-sign">' + sign + '</span>');
      parts.push('<span class="diff-text">' +
        (op.text === '' ? ' ' : escapeHtml(op.text)) + '</span>');
      parts.push('</div>');
    }
    if (opts.wrap !== false) parts.push('</div>');
    return parts.join('');
  }

  function renderInlineOpsHTML(ops, opts) {
    opts = opts || {};
    var parts = [];
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i];
      var text = escapeHtml(op.text).replace(/\n/g, '<br>');
      if (op.type === 'add') {
        parts.push('<ins class="diff-add" data-diff="add">' + text + '</ins>');
      } else if (op.type === 'del') {
        parts.push('<del class="diff-del" data-diff="del">' + text + '</del>');
      } else {
        parts.push('<span class="diff-same" data-diff="same">' + text + '</span>');
      }
    }
    return parts.join('');
  }

  /* Convenience: word-level inline HTML for two strings. opts.refine
   * additionally character-diffs each replaced word pair and marks the
   * changed characters with <mark>, GitHub-style. */
  function renderWordDiffHTML(aText, bText, opts) {
    opts = opts || {};
    var ops = diffWords(aText, bText, opts);
    if (!opts.refine) return renderInlineOpsHTML(ops, opts);
    var out = [];
    var i = 0;
    while (i < ops.length) {
      var del = ops[i].type === 'del' ? ops[i] : null;
      var add = null;
      if (del && i + 1 < ops.length && ops[i + 1].type === 'add') {
        add = ops[i + 1];
      }
      if (del && add && !/\s/.test(del.text) && !/\s/.test(add.text)) {
        var charOps = diffChars(del.text, add.text, opts);
        var delHtml = '';
        var addHtml = '';
        charOps.forEach(function (cop) {
          if (cop.type === 'same') {
            delHtml += escapeHtml(cop.text);
            addHtml += escapeHtml(cop.text);
          } else if (cop.type === 'del') {
            delHtml += '<mark>' + escapeHtml(cop.text) + '</mark>';
          } else {
            addHtml += '<mark>' + escapeHtml(cop.text) + '</mark>';
          }
        });
        out.push('<del class="diff-del" data-diff="del">' + delHtml + '</del>');
        out.push('<ins class="diff-add" data-diff="add">' + addHtml + '</ins>');
        i += 2;
      } else {
        out.push(renderInlineOpsHTML([ops[i]], opts));
        i++;
      }
    }
    return out.join('');
  }

  /* Pair ops into side-by-side rows for a two-pane viewer:
   * [{left: op|null, right: op|null, type}] where a change block zips
   * its deletions against its additions, padding the shorter side. */
  function sideBySideRows(ops) {
    var rows = [];
    var i = 0;
    while (i < ops.length) {
      if (ops[i].type === 'same') {
        rows.push({ left: ops[i], right: ops[i], type: 'same' });
        i++;
        continue;
      }
      var dels = [];
      var adds = [];
      while (i < ops.length && ops[i].type !== 'same') {
        if (ops[i].type === 'del') dels.push(ops[i]);
        else adds.push(ops[i]);
        i++;
      }
      var count = Math.max(dels.length, adds.length);
      for (var r = 0; r < count; r++) {
        rows.push({
          left: dels[r] || null,
          right: adds[r] || null,
          type: dels[r] && adds[r] ? 'change' : (dels[r] ? 'del' : 'add')
        });
      }
    }
    return rows;
  }

  function renderSideBySideHTML(ops, opts) {
    opts = opts || {};
    var rows = sideBySideRows(ops);
    var parts = ['<table class="diff-side-by-side"><tbody>'];
    rows.forEach(function (row) {
      parts.push('<tr class="diff-row diff-row-' + row.type + '">');
      [['left', row.left], ['right', row.right]].forEach(function (pair) {
        var op = pair[1];
        if (!op) {
          parts.push('<td class="diff-lineno"></td>' +
            '<td class="diff-cell diff-empty"></td>');
          return;
        }
        var lineNo = pair[0] === 'left' ? op.aIndex + 1 : op.bIndex + 1;
        parts.push('<td class="diff-lineno">' + lineNo + '</td>');
        parts.push('<td class="diff-cell diff-' + op.type +
          '" data-diff="' + op.type + '">' +
          (op.text === '' ? ' ' : escapeHtml(op.text)) + '</td>');
      });
      parts.push('</tr>');
    });
    parts.push('</tbody></table>');
    return parts.join('');
  }

  /* Colourise a unified patch text as HTML (headers, hunks, +/-). */
  function renderUnifiedHTML(patchText, opts) {
    opts = opts || {};
    var lines = splitLines(toText(patchText));
    var parts = ['<pre class="diff-unified">'];
    lines.forEach(function (line) {
      var cls = 'diff-same';
      if (line.indexOf('@@') === 0) cls = 'diff-hunk';
      else if (line.indexOf('+++') === 0 || line.indexOf('---') === 0) cls = 'diff-file';
      else if (line[0] === '+') cls = 'diff-add';
      else if (line[0] === '-') cls = 'diff-del';
      else if (line[0] === '\\') cls = 'diff-meta';
      parts.push('<span class="diff-line ' + cls + '" data-diff="' +
        cls.replace('diff-', '') + '">' + escapeHtml(line) + '</span>');
    });
    parts.push('</pre>');
    return parts.join('\n');
  }

  /* ------------------------------------------------------------------ */
  /* Unified patch parsing                                               */
  /* ------------------------------------------------------------------ */

  var HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

  function parseHunkHeader(line) {
    var match = HUNK_HEADER_RE.exec(line);
    if (!match) return null;
    return {
      aStart: parseInt(match[1], 10),
      aCount: match[2] === undefined ? 1 : parseInt(match[2], 10),
      bStart: parseInt(match[3], 10),
      bCount: match[4] === undefined ? 1 : parseInt(match[4], 10),
      section: (match[5] || '').trim()
    };
  }

  function stripPatchFilename(raw) {
    var name = raw;
    var tab = name.indexOf('\t');
    if (tab !== -1) name = name.slice(0, tab);
    name = name.trim();
    if (name.length >= 2 && name[0] === '"' && name[name.length - 1] === '"') {
      try { name = JSON.parse(name); } catch (err) { /* keep raw */ }
    }
    return name;
  }

  /* parseUnified(patchText, opts) ->
   * [{ fromFile, toFile, hunks: [{aStart, aCount, bStart, bCount,
   *    section, lines: [{type:'same'|'add'|'del', text,
   *                      noNewline?:true}]}],
   *    isNew, isDeleted, isBinary, oldMode, newMode, renameFrom,
   *    renameTo, indexLine }]
   * aStart/bStart keep the 1-based unified convention (0 when the count
   * is 0). Accepts git-style headers (diff --git, index, mode lines,
   * rename/copy notices) and plain ---/+++ patches, several files in
   * one text. opts.strict throws on malformed hunk bodies / counts
   * instead of tolerating them. */
  function parseUnified(patchText, opts) {
    opts = opts || {};
    var lines = splitLines(toText(patchText));
    var files = [];
    var gitHeaderFiles = new Set();
    var current = null;
    var hunk = null;
    var aSeen = 0;
    var bSeen = 0;

    function newFile() {
      current = {
        fromFile: null,
        toFile: null,
        hunks: [],
        isNew: false,
        isDeleted: false,
        isBinary: false,
        oldMode: null,
        newMode: null,
        renameFrom: null,
        renameTo: null,
        indexLine: null
      };
      files.push(current);
      hunk = null;
      return current;
    }

    function finishHunk() {
      if (!hunk) return;
      if (opts.strict && (aSeen !== hunk.aCount || bSeen !== hunk.bCount)) {
        throw new Error('KOS.data.diff: hunk @@ -' + hunk.aStart + ',' +
          hunk.aCount + ' +' + hunk.bStart + ',' + hunk.bCount +
          ' @@ body has ' + aSeen + '/' + bSeen + ' lines');
      }
      hunk = null;
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (hunk && aSeen < hunk.aCount || hunk && bSeen < hunk.bCount) {
        // Inside a hunk body: consume by count, not by pattern, so a
        // content line that happens to look like a header is safe.
        var marker = line[0];
        if (marker === '\\') {
          var lastLine = hunk.lines[hunk.lines.length - 1];
          if (lastLine) lastLine.noNewline = true;
          continue;
        }
        if (marker === '+' || marker === '-' || marker === ' ' || line === '') {
          var type = marker === '+' ? 'add' : (marker === '-' ? 'del' : 'same');
          hunk.lines.push({ type: type, text: line.slice(1) });
          if (type !== 'add') aSeen++;
          if (type !== 'del') bSeen++;
          continue;
        }
        if (opts.strict) {
          throw new Error('KOS.data.diff: unexpected line in hunk: ' + line);
        }
        finishHunk();
        // fall through and reinterpret this line as structure
      } else if (hunk && line[0] === '\\') {
        var tail = hunk.lines[hunk.lines.length - 1];
        if (tail) tail.noNewline = true;
        continue;
      }

      if (line.indexOf('diff --git ') === 0) {
        finishHunk();
        newFile();
        gitHeaderFiles.add(current);
        var rest = line.slice('diff --git '.length);
        var splitAt = rest.indexOf(' b/');
        if (splitAt !== -1) {
          current.fromFile = rest.slice(0, splitAt);
          current.toFile = rest.slice(splitAt + 1);
        }
        continue;
      }
      if (line.indexOf('--- ') === 0) {
        finishHunk();
        if (!current || current.hunks.length > 0 ||
            (current.fromFile !== null && current.toFile !== null &&
             !gitHeaderFiles.has(current))) {
          newFile();
        }
        gitHeaderFiles.delete(current);
        current.fromFile = stripPatchFilename(line.slice(4));
        if (current.fromFile === '/dev/null') current.isNew = true;
        continue;
      }
      if (line.indexOf('+++ ') === 0) {
        if (!current) newFile();
        current.toFile = stripPatchFilename(line.slice(4));
        if (current.toFile === '/dev/null') current.isDeleted = true;
        continue;
      }
      var header = parseHunkHeader(line);
      if (header) {
        finishHunk();
        if (!current) newFile();
        hunk = {
          aStart: header.aStart,
          aCount: header.aCount,
          bStart: header.bStart,
          bCount: header.bCount,
          section: header.section,
          lines: []
        };
        current.hunks.push(hunk);
        aSeen = 0;
        bSeen = 0;
        continue;
      }
      if (!current) {
        if (line.trim() === '') continue;
        if (opts.strict) {
          throw new Error('KOS.data.diff: unrecognized patch line: ' + line);
        }
        continue;
      }
      if (line.indexOf('index ') === 0) current.indexLine = line.slice(6);
      else if (line.indexOf('new file mode ') === 0) {
        current.isNew = true;
        current.newMode = line.slice('new file mode '.length).trim();
      } else if (line.indexOf('deleted file mode ') === 0) {
        current.isDeleted = true;
        current.oldMode = line.slice('deleted file mode '.length).trim();
      } else if (line.indexOf('old mode ') === 0) {
        current.oldMode = line.slice('old mode '.length).trim();
      } else if (line.indexOf('new mode ') === 0) {
        current.newMode = line.slice('new mode '.length).trim();
      } else if (line.indexOf('rename from ') === 0) {
        current.renameFrom = line.slice('rename from '.length);
      } else if (line.indexOf('rename to ') === 0) {
        current.renameTo = line.slice('rename to '.length);
      } else if (line.indexOf('copy from ') === 0) {
        current.renameFrom = line.slice('copy from '.length);
      } else if (line.indexOf('copy to ') === 0) {
        current.renameTo = line.slice('copy to '.length);
      } else if (line.indexOf('Binary files ') === 0 ||
                 line.indexOf('GIT binary patch') === 0) {
        current.isBinary = true;
      }
      // Anything else (commit messages in format-patch output, blank
      // separators) is ignored unless strict mode already threw above.
    }
    finishHunk();
    return files.filter(function (file) {
      return file.hunks.length > 0 || file.isBinary || file.renameFrom ||
        file.fromFile !== null || file.toFile !== null;
    });
  }

  function isPatchText(text) {
    var s = toText(text);
    return /^--- /m.test(s) && /^\+\+\+ /m.test(s) && /^@@ /m.test(s) ||
      /^diff --git /m.test(s);
  }

  function patchStats(patchText) {
    var files = isArray(patchText) ? patchText : parseUnified(patchText);
    var result = {
      files: files.length,
      hunks: 0,
      added: 0,
      deleted: 0,
      perFile: []
    };
    files.forEach(function (file) {
      var entry = {
        fromFile: file.fromFile,
        toFile: file.toFile,
        hunks: file.hunks.length,
        added: 0,
        deleted: 0
      };
      file.hunks.forEach(function (hunk) {
        result.hunks++;
        hunk.lines.forEach(function (line) {
          if (line.type === 'add') { entry.added++; result.added++; }
          if (line.type === 'del') { entry.deleted++; result.deleted++; }
        });
      });
      result.perFile.push(entry);
    });
    return result;
  }

  /* Reverse a patch (swap from/to, +/- and hunk ranges) so it undoes
   * the original. Accepts patch text or a parseUnified result. */
  function reversePatch(patchInput) {
    var files = isArray(patchInput) ? patchInput : parseUnified(patchInput);
    var out = [];
    files.forEach(function (file) {
      out.push('--- ' + (file.toFile || 'b'));
      out.push('+++ ' + (file.fromFile || 'a'));
      file.hunks.forEach(function (hunk) {
        var reversed = {
          aStart: hunk.bCount === 0 ? hunk.bStart : hunk.bStart - 1,
          aCount: hunk.bCount,
          bStart: hunk.aCount === 0 ? hunk.aStart : hunk.aStart - 1,
          bCount: hunk.aCount
        };
        out.push(formatHunkHeader(reversed, hunk.section));
        hunk.lines.forEach(function (line) {
          var sign = line.type === 'add' ? '-' :
            (line.type === 'del' ? '+' : ' ');
          out.push(sign + line.text);
          if (line.noNewline) out.push('\\ No newline at end of file');
        });
      });
    });
    return out.length ? out.join('\n') + '\n' : '';
  }

  /* ------------------------------------------------------------------ */
  /* Patch application                                                   */
  /* ------------------------------------------------------------------ */

  function hunkSides(hunk, reverse) {
    var oldLines = [];
    var newLines = [];
    var oldNoNewline = false;
    var newNoNewline = false;
    hunk.lines.forEach(function (line) {
      var type = line.type;
      if (reverse) {
        type = type === 'add' ? 'del' : (type === 'del' ? 'add' : 'same');
      }
      if (type !== 'add') {
        oldLines.push(line.text);
        if (line.noNewline) oldNoNewline = true;
      }
      if (type !== 'del') {
        newLines.push(line.text);
        if (line.noNewline) newNoNewline = true;
      }
    });
    return {
      oldLines: oldLines,
      newLines: newLines,
      oldNoNewline: oldNoNewline,
      newNoNewline: newNoNewline
    };
  }

  function linesMatchAt(lines, at, expected, keyFn) {
    if (at < 0 || at + expected.length > lines.length) return false;
    for (var i = 0; i < expected.length; i++) {
      var actual = keyFn ? keyFn(lines[at + i]) : lines[at + i];
      var want = keyFn ? keyFn(expected[i]) : expected[i];
      if (actual !== want) return false;
    }
    return true;
  }

  /* Find where a hunk's old side matches, searching outward from the
   * expected position (0, +1, -1, +2, -2, ...). With opts.fuzz > 0,
   * leading/trailing context lines may be dropped (up to fuzz per side,
   * like GNU patch) when an exact-context match fails everywhere.
   * Returns {at, fuzzUsed, dropLead, dropTrail} or null. */
  function locateHunk(lines, expected, hunk, contextLead, contextTrail, opts) {
    var keyFn = makeKeyFn(opts);
    var maxOffset = opts.maxOffset === undefined
      ? Math.max(lines.length, 100)
      : opts.maxOffset;
    var maxFuzz = clampInt(opts.fuzz, 0, 3, 0);
    for (var fuzz = 0; fuzz <= maxFuzz; fuzz++) {
      var dropLead = Math.min(fuzz, contextLead);
      var dropTrail = Math.min(fuzz, contextTrail);
      var core = expected.slice(dropLead, expected.length - dropTrail);
      for (var distance = 0; distance <= maxOffset; distance++) {
        var offsets = distance === 0 ? [0] : [distance, -distance];
        for (var o = 0; o < offsets.length; o++) {
          var at = hunk.expectedAt + offsets[o] + dropLead;
          if (linesMatchAt(lines, at, core, keyFn)) {
            return {
              at: at - dropLead,
              coreAt: at,
              coreLength: core.length,
              fuzzUsed: fuzz,
              offset: offsets[o]
            };
          }
        }
        if (hunk.expectedAt + distance > lines.length &&
            hunk.expectedAt - distance < -expected.length) break;
      }
    }
    return null;
  }

  /* applyPatch(text, patchText, opts) -> newText
   * Applies every hunk of every file section in order (single-file
   * patches are the norm; multi-file input applies sequentially to the
   * same text, which suits stacked patches of one file).
   * opts: reverse, fuzz (0..3 context lines droppable per side),
   *       maxOffset (fuzzy position search radius, default whole file),
   *       ignoreWhitespace / ignoreCase (match context loosely; the
   *       replacement still writes the patch's new lines verbatim),
   *       onHunk(info) callback per applied hunk.
   * Throws an Error naming the hunk when it cannot be located.
   * Trailing-newline state follows the patch's "\ No newline" markers;
   * without markers the input's own trailing newline is preserved. */
  function applyPatch(text, patchText, opts) {
    opts = opts || {};
    var files = isArray(patchText) ? patchText : parseUnified(patchText, opts);
    if (files.length === 0) {
      throw new Error('KOS.data.diff: applyPatch found no file patch');
    }
    var info = splitLinesInfo(toText(text));
    var lines = info.lines.slice();
    var trailingNewline = info.trailingNewline;
    var delta = 0;
    files.forEach(function (file) {
      if (file.isBinary) {
        throw new Error('KOS.data.diff: cannot apply binary patch for ' +
          (file.toFile || file.fromFile || '(unknown file)'));
      }
      file.hunks.forEach(function (hunk, hunkIndex) {
        var sides = hunkSides(hunk, !!opts.reverse);
        var aStart = opts.reverse ? hunk.bStart : hunk.aStart;
        var aCount = opts.reverse ? hunk.bCount : hunk.aCount;
        var expectedAt = (aCount === 0 ? aStart : aStart - 1) + delta;
        var contextLead = 0;
        while (contextLead < hunk.lines.length &&
               hunk.lines[contextLead].type === 'same') contextLead++;
        var contextTrail = 0;
        while (contextTrail < hunk.lines.length &&
               hunk.lines[hunk.lines.length - 1 - contextTrail].type === 'same') {
          contextTrail++;
        }
        var located = locateHunk(lines, sides.oldLines,
          { expectedAt: expectedAt }, contextLead, contextTrail, opts);
        if (!located) {
          throw new Error('KOS.data.diff: patch hunk ' + (hunkIndex + 1) +
            ' (@@ -' + hunk.aStart + ',' + hunk.aCount + ' +' +
            hunk.bStart + ',' + hunk.bCount + ' @@) does not apply' +
            (file.toFile ? ' to ' + file.toFile : '') +
            ': context not found near line ' + (expectedAt + 1));
        }
        var dropLead = located.coreAt - located.at;
        var dropTrail = sides.oldLines.length - dropLead - located.coreLength;
        var replacement = sides.newLines.slice(
          dropLead, sides.newLines.length - dropTrail);
        var touchesEnd = located.coreAt + located.coreLength >= lines.length;
        lines.splice.apply(lines,
          [located.coreAt, located.coreLength].concat(replacement));
        delta += sides.newLines.length - sides.oldLines.length;
        if (touchesEnd) {
          if (sides.newNoNewline) trailingNewline = false;
          else if (sides.oldNoNewline) trailingNewline = true;
          else {
            // No markers: if the hunk's final new-side line is an
            // addition (replaced/created/inserted final line) it is
            // newline-terminated in the patch; if it is context, the
            // input's own trailing-newline state is preserved.
            var lastNewType = null;
            for (var li = hunk.lines.length - 1; li >= 0; li--) {
              var lt = hunk.lines[li].type;
              if (opts.reverse) {
                lt = lt === 'add' ? 'del' : (lt === 'del' ? 'add' : 'same');
              }
              if (lt !== 'del') { lastNewType = lt; break; }
            }
            if (lastNewType === 'add' && replacement.length > 0) {
              trailingNewline = true;
            }
          }
        }
        if (typeof opts.onHunk === 'function') {
          opts.onHunk({
            file: file,
            hunkIndex: hunkIndex,
            at: located.at,
            offset: located.offset,
            fuzzUsed: located.fuzzUsed
          });
        }
      });
    });
    if (lines.length === 0) return '';
    return joinLines(lines, {
      trailingNewline: trailingNewline,
      eol: opts.eol || info.eol
    });
  }

  /* Dry-run variant: returns {ok, text?, error?} instead of throwing. */
  function tryApplyPatch(text, patchText, opts) {
    try {
      return { ok: true, text: applyPatch(text, patchText, opts) };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  /* ------------------------------------------------------------------ */
  /* Three-way merge                                                     */
  /* ------------------------------------------------------------------ */

  /* Extract base-relative change ranges from base->side ops:
   * [{baseStart, baseEnd, lines}] meaning base[baseStart..baseEnd) is
   * replaced by `lines` (empty base range = pure insertion, empty
   * lines = pure deletion). */
  function changesFromOps(ops) {
    var changes = [];
    var i = 0;
    while (i < ops.length) {
      if (ops[i].type === 'same') { i++; continue; }
      var baseStart = null;
      var baseEnd = null;
      var lines = [];
      while (i < ops.length && ops[i].type !== 'same') {
        var op = ops[i];
        if (op.type === 'del') {
          if (baseStart === null) baseStart = op.aIndex;
          baseEnd = op.aIndex + 1;
        } else {
          if (baseStart === null) baseStart = op.aIndex;
          if (baseEnd === null) baseEnd = op.aIndex;
          lines.push(op.text);
        }
        i++;
      }
      changes.push({
        baseStart: baseStart,
        baseEnd: baseEnd === null ? baseStart : baseEnd,
        lines: lines
      });
    }
    return changes;
  }

  function applyChangesToRange(baseLines, rangeStart, rangeEnd, changes) {
    var out = [];
    var cursor = rangeStart;
    changes.forEach(function (change) {
      for (var i = cursor; i < change.baseStart; i++) out.push(baseLines[i]);
      for (var j = 0; j < change.lines.length; j++) out.push(change.lines[j]);
      cursor = change.baseEnd;
    });
    for (var k = cursor; k < rangeEnd; k++) out.push(baseLines[k]);
    return out;
  }

  function normalizeLabels(opts) {
    var labels = (opts && opts.labels) || {};
    if (isArray(labels)) {
      return {
        ours: labels[0] || 'ours',
        base: labels[1] || 'base',
        theirs: labels[2] || 'theirs'
      };
    }
    return {
      ours: labels.ours || (opts && opts.oursLabel) || 'ours',
      base: labels.base || (opts && opts.baseLabel) || 'base',
      theirs: labels.theirs || (opts && opts.theirsLabel) || 'theirs'
    };
  }

  /* merge3(base, ours, theirs, opts) ->
   *   { ok, text, conflicts: [{baseStart, base, ours, theirs}],
   *     lines, stats: {cleanRegions, conflictRegions, ...} }
   * baseStart is a 0-based line index into base.
   * opts.labels {ours, base, theirs} (or [ours, base, theirs]) names
   * the conflict markers; opts.conflictStyle 'diff3' adds the
   * ||||||| base section between ours and =======.
   * Resolution rules per overlapping region: if only one side changed
   * it, take that side; if both changed it identically, take it once;
   * otherwise emit conflict markers. Changes to adjacent but distinct
   * lines do not overlap and merge cleanly; two insertions at the same
   * point conflict unless identical, while an insertion exactly at the
   * edge of the other side's edit merges beside it. */
  function merge3(baseText, oursText, theirsText, opts) {
    opts = opts || {};
    var baseInfo = splitLinesInfo(toText(baseText));
    var oursInfo = splitLinesInfo(toText(oursText));
    var theirsInfo = splitLinesInfo(toText(theirsText));
    var base = baseInfo.lines;
    var oursChanges = changesFromOps(diffArrays(base, oursInfo.lines, opts));
    var theirsChanges = changesFromOps(diffArrays(base, theirsInfo.lines, opts));
    var labels = normalizeLabels(opts);

    var tagged = [];
    oursChanges.forEach(function (change) {
      tagged.push({ side: 'ours', change: change });
    });
    theirsChanges.forEach(function (change) {
      tagged.push({ side: 'theirs', change: change });
    });
    tagged.sort(function (p, q) {
      if (p.change.baseStart !== q.change.baseStart) {
        return p.change.baseStart - q.change.baseStart;
      }
      // Insertions sort before replacements at the same position so an
      // edge insertion lands before the other side's rewritten block.
      var pLen = p.change.baseEnd - p.change.baseStart;
      var qLen = q.change.baseEnd - q.change.baseStart;
      if (pLen !== qLen) return pLen - qLen;
      return p.side === 'ours' ? -1 : 1;
    });

    var outLines = [];
    var conflicts = [];
    var cursor = 0;
    var cleanRegions = 0;
    var index = 0;

    function emitBaseUntil(position) {
      while (cursor < position) {
        outLines.push(base[cursor]);
        cursor++;
      }
    }

    while (index < tagged.length) {
      var first = tagged[index];
      var clusterStart = first.change.baseStart;
      var clusterEnd = first.change.baseEnd;
      var cluster = [first];
      index++;
      // Grow the cluster while the next change overlaps it. Overlap
      // means positive-length intersection, an insertion strictly
      // inside the cluster range, or a second insertion at the exact
      // point of a pure-insertion cluster.
      while (index < tagged.length) {
        var next = tagged[index].change;
        var overlaps = next.baseStart < clusterEnd ||
          (clusterStart === clusterEnd &&
            next.baseStart === clusterStart && next.baseEnd === next.baseStart);
        if (!overlaps) break;
        cluster.push(tagged[index]);
        if (next.baseEnd > clusterEnd) clusterEnd = next.baseEnd;
        index++;
      }
      emitBaseUntil(clusterStart);
      var baseSegment = base.slice(clusterStart, clusterEnd);
      var oursSegment = applyChangesToRange(base, clusterStart, clusterEnd,
        cluster.filter(function (entry) { return entry.side === 'ours'; })
          .map(function (entry) { return entry.change; }));
      var theirsSegment = applyChangesToRange(base, clusterStart, clusterEnd,
        cluster.filter(function (entry) { return entry.side === 'theirs'; })
          .map(function (entry) { return entry.change; }));
      var oursChanged = !arraysEqual(oursSegment, baseSegment);
      var theirsChanged = !arraysEqual(theirsSegment, baseSegment);
      if (!oursChanged && !theirsChanged) {
        baseSegment.forEach(function (line) { outLines.push(line); });
      } else if (oursChanged && !theirsChanged) {
        oursSegment.forEach(function (line) { outLines.push(line); });
        cleanRegions++;
      } else if (theirsChanged && !oursChanged) {
        theirsSegment.forEach(function (line) { outLines.push(line); });
        cleanRegions++;
      } else if (arraysEqual(oursSegment, theirsSegment)) {
        oursSegment.forEach(function (line) { outLines.push(line); });
        cleanRegions++;
      } else {
        conflicts.push({
          baseStart: clusterStart,
          base: baseSegment,
          ours: oursSegment,
          theirs: theirsSegment
        });
        outLines.push('<<<<<<< ' + labels.ours);
        oursSegment.forEach(function (line) { outLines.push(line); });
        if (opts.conflictStyle === 'diff3') {
          outLines.push('||||||| ' + labels.base);
          baseSegment.forEach(function (line) { outLines.push(line); });
        }
        outLines.push('=======');
        theirsSegment.forEach(function (line) { outLines.push(line); });
        outLines.push('>>>>>>> ' + labels.theirs);
      }
      cursor = clusterEnd;
    }
    emitBaseUntil(base.length);

    // Trailing newline: whichever side changed it relative to base
    // wins; if both changed it the same way that value stands.
    var trailing = baseInfo.trailingNewline;
    if (oursInfo.trailingNewline !== baseInfo.trailingNewline &&
        theirsInfo.trailingNewline === baseInfo.trailingNewline) {
      trailing = oursInfo.trailingNewline;
    } else if (theirsInfo.trailingNewline !== baseInfo.trailingNewline &&
               oursInfo.trailingNewline === baseInfo.trailingNewline) {
      trailing = theirsInfo.trailingNewline;
    } else if (oursInfo.trailingNewline === theirsInfo.trailingNewline) {
      trailing = oursInfo.trailingNewline;
    }
    if (opts.trailingNewline !== undefined) trailing = !!opts.trailingNewline;

    return {
      ok: conflicts.length === 0,
      text: outLines.length === 0 ? '' : joinLines(outLines, {
        trailingNewline: trailing,
        eol: opts.eol || baseInfo.eol
      }),
      lines: outLines,
      conflicts: conflicts,
      stats: {
        cleanRegions: cleanRegions,
        conflictRegions: conflicts.length,
        oursChanges: oursChanges.length,
        theirsChanges: theirsChanges.length,
        baseLines: base.length,
        resultLines: outLines.length
      }
    };
  }

  /* diff3-style chunk view of the same computation, for UIs that want
   * to render regions instead of marker text:
   * [{type:'stable'|'ours'|'theirs'|'both'|'conflict', baseStart,
   *   base, ours, theirs}] covering the whole file in order. */
  function diff3Chunks(baseText, oursText, theirsText, opts) {
    opts = opts || {};
    var base = splitLines(toText(baseText));
    var merged = merge3(baseText, oursText, theirsText,
      Object.assign({}, opts, { conflictStyle: 'diff3' }));
    // Recompute region boundaries from the conflict list plus a walk
    // over change ranges; simpler and exact: reuse merge internals by
    // classifying each maximal span between conflicts.
    var chunks = [];
    var conflictByStart = new Map();
    merged.conflicts.forEach(function (conflict) {
      conflictByStart.set(conflict.baseStart, conflict);
    });
    var oursChanges = changesFromOps(
      diffArrays(base, splitLines(toText(oursText)), opts));
    var theirsChanges = changesFromOps(
      diffArrays(base, splitLines(toText(theirsText)), opts));
    var boundaries = new Set([0, base.length]);
    oursChanges.concat(theirsChanges).forEach(function (change) {
      boundaries.add(change.baseStart);
      boundaries.add(change.baseEnd);
    });
    merged.conflicts.forEach(function (conflict) {
      boundaries.add(conflict.baseStart);
      boundaries.add(conflict.baseStart + conflict.base.length);
    });
    var sorted = Array.from(boundaries).sort(function (x, y) { return x - y; });
    for (var i = 0; i + 1 < sorted.length; i++) {
      var start = sorted[i];
      var end = sorted[i + 1];
      var conflict = conflictByStart.get(start);
      if (conflict && conflict.base.length === 0) {
        // Zero-width conflict: both sides inserted different lines at
        // this point. Emit it, then still process the following span.
        chunks.push({
          type: 'conflict',
          baseStart: start,
          base: [],
          ours: conflict.ours,
          theirs: conflict.theirs
        });
      } else if (conflict && end === start + conflict.base.length) {
        chunks.push({
          type: 'conflict',
          baseStart: start,
          base: conflict.base,
          ours: conflict.ours,
          theirs: conflict.theirs
        });
        continue;
      }
      // Pure insertions at this boundary form their own zero-width
      // chunk (unless already reported as the conflict above), so the
      // following span stays classified by its own changes only.
      var oursIns = oursChanges.filter(function (change) {
        return change.baseStart === start && change.baseEnd === start;
      });
      var theirsIns = theirsChanges.filter(function (change) {
        return change.baseStart === start && change.baseEnd === start;
      });
      if ((oursIns.length || theirsIns.length) &&
          !(conflict && conflict.base.length === 0)) {
        var oursInsLines = [];
        var theirsInsLines = [];
        oursIns.forEach(function (c) { oursInsLines = oursInsLines.concat(c.lines); });
        theirsIns.forEach(function (c) { theirsInsLines = theirsInsLines.concat(c.lines); });
        chunks.push({
          type: oursInsLines.length && theirsInsLines.length ? 'both' :
            (oursInsLines.length ? 'ours' : 'theirs'),
          baseStart: start,
          base: [],
          ours: oursInsLines,
          theirs: theirsInsLines
        });
      }
      var baseSegment = base.slice(start, end);
      var oursSegment = applyChangesToRange(base, start, end,
        oursChanges.filter(function (change) {
          return change.baseStart >= start && change.baseEnd <= end &&
            !(change.baseStart === start && change.baseEnd === start);
        }));
      var theirsSegment = applyChangesToRange(base, start, end,
        theirsChanges.filter(function (change) {
          return change.baseStart >= start && change.baseEnd <= end &&
            !(change.baseStart === start && change.baseEnd === start);
        }));
      var oursChanged = !arraysEqual(oursSegment, baseSegment);
      var theirsChanged = !arraysEqual(theirsSegment, baseSegment);
      var type = 'stable';
      if (oursChanged && theirsChanged) type = 'both';
      else if (oursChanged) type = 'ours';
      else if (theirsChanged) type = 'theirs';
      var last = chunks[chunks.length - 1];
      if (last && last.type === type && type !== 'conflict') {
        last.base = last.base.concat(baseSegment);
        last.ours = last.ours.concat(oursSegment);
        last.theirs = last.theirs.concat(theirsSegment);
      } else {
        chunks.push({
          type: type,
          baseStart: start,
          base: baseSegment,
          ours: oursSegment,
          theirs: theirsSegment
        });
      }
    }
    // Insertions at EOF produce no base span; surface them as a final
    // zero-width chunk when either side appended lines.
    var tailOurs = oursChanges.filter(function (c) {
      return c.baseStart === base.length;
    });
    var tailTheirs = theirsChanges.filter(function (c) {
      return c.baseStart === base.length;
    });
    if (tailOurs.length || tailTheirs.length) {
      var oursTail = [];
      var theirsTail = [];
      tailOurs.forEach(function (c) { oursTail = oursTail.concat(c.lines); });
      tailTheirs.forEach(function (c) { theirsTail = theirsTail.concat(c.lines); });
      var tailConflict = merged.conflicts.some(function (c) {
        return c.baseStart === base.length;
      });
      chunks.push({
        type: tailConflict ? 'conflict' :
          (oursTail.length && theirsTail.length ? 'both' :
            (oursTail.length ? 'ours' : 'theirs')),
        baseStart: base.length,
        base: [],
        ours: oursTail,
        theirs: theirsTail
      });
    }
    return chunks;
  }

  /* Apply the change (fromBase -> fromTip) onto target: a cherry-pick
   * expressed as a three-way merge with fromBase as ancestor. */
  function cherryPick(targetText, fromBaseText, fromTipText, opts) {
    return merge3(fromBaseText, targetText, fromTipText, opts);
  }

  /* Revert the change (fromBase -> fromTip) out of target. */
  function revertChange(targetText, fromBaseText, fromTipText, opts) {
    return merge3(fromTipText, targetText, fromBaseText, opts);
  }

  /* ------------------------------------------------------------------ */
  /* Blame / annotate                                                    */
  /* ------------------------------------------------------------------ */

  /* Track the origin of every line of the newest revision.
   * revisions: [{id?, author?, text}] oldest first.
   * Returns [{line, text, revisionIndex, revisionId, author}] for the
   * final revision, where unchanged lines keep the revision that
   * introduced them and added/rewritten lines belong to the revision
   * that added them. */
  function blame(revisions, opts) {
    opts = opts || {};
    if (!isArray(revisions) || revisions.length === 0) return [];
    var current = splitLines(toText(revisions[0].text)).map(function (line) {
      return { text: line, revisionIndex: 0 };
    });
    for (var r = 1; r < revisions.length; r++) {
      var prevLines = current.map(function (entry) { return entry.text; });
      var nextLines = splitLines(toText(revisions[r].text));
      var ops = diffArrays(prevLines, nextLines, opts);
      var next = [];
      ops.forEach(function (op) {
        if (op.type === 'same') next.push(current[op.aIndex]);
        else if (op.type === 'add') {
          next.push({ text: op.text, revisionIndex: r });
        }
      });
      current = next;
    }
    return current.map(function (entry, idx) {
      var revision = revisions[entry.revisionIndex] || {};
      return {
        line: idx + 1,
        text: entry.text,
        revisionIndex: entry.revisionIndex,
        revisionId: revision.id === undefined ? entry.revisionIndex : revision.id,
        author: revision.author || null
      };
    });
  }

  /* Which lines of `text` changed relative to `baseText`, as merged
   * 1-based ranges [{start, end, type}] on the b side (for gutter
   * decorations in an editor) plus deleted-line markers. */
  function changedRanges(baseText, text, opts) {
    var ops = diffLines(baseText, text, opts);
    var ranges = [];
    var i = 0;
    while (i < ops.length) {
      if (ops[i].type === 'same') { i++; continue; }
      var firstAdd = null;
      var lastAdd = null;
      var firstDel = null;
      var lastDel = null;
      while (i < ops.length && ops[i].type !== 'same') {
        var op = ops[i];
        if (op.type === 'add') {
          if (firstAdd === null) firstAdd = op.bIndex;
          lastAdd = op.bIndex;
        } else {
          if (firstDel === null) firstDel = op.aIndex;
          lastDel = op.aIndex;
        }
        i++;
      }
      if (firstAdd !== null) {
        ranges.push({
          start: firstAdd + 1,
          end: lastAdd + 1,
          type: firstDel !== null ? 'modified' : 'added'
        });
      } else if (firstDel !== null) {
        ranges.push({
          start: Math.max(1, firstDel + 1),
          end: Math.max(1, firstDel + 1),
          type: 'deleted',
          deletedCount: lastDel - firstDel + 1,
          afterLine: firstDel
        });
      }
    }
    return ranges;
  }

  /* Binary detection in the spirit of git: a NUL byte in the first
   * 8000 bytes. Accepts string, Uint8Array or ArrayBuffer. */
  function isBinary(input) {
    var limit = 8000;
    if (typeof input === 'string') {
      var end = Math.min(input.length, limit);
      for (var i = 0; i < end; i++) {
        if (input.charCodeAt(i) === 0) return true;
      }
      return false;
    }
    var bytes = null;
    if (typeof Uint8Array !== 'undefined' && input instanceof Uint8Array) {
      bytes = input;
    } else if (typeof ArrayBuffer !== 'undefined' && input instanceof ArrayBuffer) {
      bytes = new Uint8Array(input);
    }
    if (!bytes) return false;
    var byteEnd = Math.min(bytes.length, limit);
    for (var j = 0; j < byteEnd; j++) {
      if (bytes[j] === 0) return true;
    }
    return false;
  }

  function binaryDiffSummary(aInput, bInput) {
    function sizeOf(input) {
      if (typeof input === 'string') return input.length;
      if (input && typeof input.byteLength === 'number') return input.byteLength;
      if (input && typeof input.length === 'number') return input.length;
      return 0;
    }
    var aSize = sizeOf(aInput);
    var bSize = sizeOf(bInput);
    return {
      binary: isBinary(aInput) || isBinary(bInput),
      aSize: aSize,
      bSize: bSize,
      sizeDelta: bSize - aSize,
      identical: aSize === bSize &&
        (typeof aInput !== 'string' || aInput === bInput)
    };
  }

  /* ------------------------------------------------------------------ */
  /* Human-readable summaries                                            */
  /* ------------------------------------------------------------------ */

  /* git --stat style bar: " file.txt | 12 ++++++------" scaled to
   * opts.width (default 40) plus/minus cells. */
  function formatStatBar(name, added, deleted, opts) {
    opts = opts || {};
    var width = clampInt(opts.width, 4, 200, 40);
    var total = added + deleted;
    var plus = 0;
    var minus = 0;
    if (total > 0) {
      if (total <= width) {
        plus = added;
        minus = deleted;
      } else {
        plus = Math.max(added > 0 ? 1 : 0,
          Math.round((added / total) * width));
        minus = Math.max(deleted > 0 ? 1 : 0, width - plus);
        if (plus + minus > width) minus = width - plus;
      }
    }
    var bar = '';
    var i;
    for (i = 0; i < plus; i++) bar += '+';
    for (i = 0; i < minus; i++) bar += '-';
    return ' ' + name + ' | ' + total + ' ' + bar;
  }

  function summarizeDiff(aText, bText, opts) {
    var result = diffStats(aText, bText, opts);
    if (result.identical) return '無變更 (no changes)';
    var parts = [];
    if (result.added) parts.push('新增 ' + result.added + ' 行');
    if (result.deleted) parts.push('刪除 ' + result.deleted + ' 行');
    if (result.movedLines) parts.push('移動 ' + result.movedLines + ' 行');
    parts.push('相似度 ' + Math.round(result.similarity * 100) + '%');
    return parts.join('、');
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                          */
  /* ------------------------------------------------------------------ */

  KOS.data.diff = {
    // line splitting / joining
    splitLines: splitLines,
    splitLinesInfo: splitLinesInfo,
    joinLines: joinLines,
    detectEol: detectEol,
    hasTrailingNewline: hasTrailingNewline,
    normalizeLineEndings: normalizeLineEndings,
    // tokenizers
    tokenizeWords: tokenizeWords,
    tokenizeChars: tokenizeChars,
    tokenizeSentences: tokenizeSentences,
    // core diffs
    diffArrays: diffArrays,
    diffLines: diffLines,
    diffWords: diffWords,
    diffChars: diffChars,
    diffSentences: diffSentences,
    // op utilities
    applyOps: applyOps,
    reconstructText: reconstructText,
    validateOps: validateOps,
    invertOps: invertOps,
    coalesceOps: coalesceOps,
    groupChangeBlocks: groupChangeBlocks,
    semanticCleanup: semanticCleanup,
    slideChangeBlocks: slideChangeBlocks,
    normalizeOps: normalizeOps,
    changesFromOps: changesFromOps,
    // statistics & similarity
    stats: stats,
    diffStats: diffStats,
    similarity: similarity,
    trigramSimilarity: trigramSimilarity,
    levenshtein: levenshtein,
    editDistance: levenshtein,
    longestCommonSubsequence: longestCommonSubsequence,
    detectMoves: detectMoves,
    changedRanges: changedRanges,
    summarizeDiff: summarizeDiff,
    formatStatBar: formatStatBar,
    // unified format
    groupIntoHunks: groupIntoHunks,
    formatHunkHeader: formatHunkHeader,
    parseHunkHeader: parseHunkHeader,
    unifiedDiff: unifiedDiff,
    opsToUnified: opsToUnified,
    parseUnified: parseUnified,
    isPatchText: isPatchText,
    patchStats: patchStats,
    reversePatch: reversePatch,
    applyPatch: applyPatch,
    tryApplyPatch: tryApplyPatch,
    // merge
    merge3: merge3,
    diff3Chunks: diff3Chunks,
    cherryPick: cherryPick,
    revertChange: revertChange,
    blame: blame,
    // rendering (pure strings, no DOM)
    escapeHtml: escapeHtml,
    escapeAttr: escapeAttr,
    renderOpsHTML: renderOpsHTML,
    renderInlineOpsHTML: renderInlineOpsHTML,
    renderWordDiffHTML: renderWordDiffHTML,
    sideBySideRows: sideBySideRows,
    renderSideBySideHTML: renderSideBySideHTML,
    renderUnifiedHTML: renderUnifiedHTML,
    // binary helpers
    isBinary: isBinary,
    binaryDiffSummary: binaryDiffSummary
  };
})();
