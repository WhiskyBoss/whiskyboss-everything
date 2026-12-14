// WhiskyBoss Studio — 時間軸 / 編曲引擎（純邏輯，無 DOM；繪製由 daw-ui.js 負責）
// Clip={id,name,startBeat,lengthBeats,notes,loopCount,muted,...}
// Track={id,name,type,instrument,clips,volume,pan,mute,solo,effects,automation}
// Project={bpm,tempoMap,timeSig,tracks,markers,loop,...}
var KOS = globalThis.KOS || (globalThis.KOS = {});
KOS.daw = KOS.daw || {};
(function () {
  'use strict';

  // ---------- 基礎工具 ----------
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, dflt) { return isNum(v) ? v : dflt; }
  function mod(n, m) { return ((n % m) + m) % m; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function epsEq(a, b, eps) { return Math.abs(a - b) <= (eps == null ? 1e-9 : eps); }
  function deepClone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }

  var idCounter = 0;
  function nextId(prefix) {
    idCounter += 1;
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + idCounter.toString(36);
  }
  function makeRng(seed) {
    var a = (seed == null ? 987654321 : seed) >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------- Clip / Track / Project 模型 ----------
  var TRACK_TYPES = [
    { id: 'midi', label: 'MIDI 軌' },
    { id: 'audio', label: '音訊軌' },
    { id: 'drum', label: '鼓軌' },
    { id: 'bus', label: '匯流排' },
    { id: 'folder', label: '資料夾軌' },
    { id: 'master', label: '主輸出' }
  ];
  function trackTypeList() {
    return TRACK_TYPES.map(function (t) { return { id: t.id, label: t.label }; });
  }
  var CLIP_COLORS = [
    '#4da3ff', '#ff7a59', '#ffd166', '#6ee7a0', '#c792ea', '#ff6b9d',
    '#4dd0e1', '#a3d653', '#ffb74d', '#90a4ae', '#f06292', '#7986cb'
  ];
  function makeClip(opts) {
    opts = opts || {};
    return {
      id: opts.id || nextId('clip'),
      name: opts.name || '片段',
      startBeat: Math.max(0, num(opts.startBeat, 0)),
      lengthBeats: Math.max(0.01, num(opts.lengthBeats, 4)),
      offsetBeats: Math.max(0, num(opts.offsetBeats, 0)), // 內容起始偏移（trim 用）
      notes: deepClone(opts.notes || []),
      loopCount: Math.max(1, Math.round(num(opts.loopCount, 1))),
      muted: !!opts.muted,
      color: opts.color || CLIP_COLORS[idCounter % CLIP_COLORS.length],
      gainDb: num(opts.gainDb, 0),
      fadeInBeats: Math.max(0, num(opts.fadeInBeats, 0)),
      fadeOutBeats: Math.max(0, num(opts.fadeOutBeats, 0)),
      fadeCurve: opts.fadeCurve || 'equalPower',
      gainEnvelope: deepClone(opts.gainEnvelope || []), // [{beat(相對), db, curve}]
      transpose: Math.round(num(opts.transpose, 0)),
      stretchRatio: num(opts.stretchRatio, 1),
      audioRef: opts.audioRef || null,
      frozen: !!opts.frozen
    };
  }
  function cloneClip(clip) { return deepClone(clip); }
  function clipEnd(clip) {
    return clip.startBeat + clip.lengthBeats * Math.max(1, clip.loopCount || 1);
  }
  function clipContentEnd(clip) { return clip.startBeat + clip.lengthBeats; }
  function clipDuration(clip) { return clipEnd(clip) - clip.startBeat; }
  function sortClips(clips) {
    return (clips || []).slice().sort(function (a, b) {
      return a.startBeat - b.startBeat || String(a.id).localeCompare(String(b.id));
    });
  }
  function makeTrack(opts) {
    opts = opts || {};
    return {
      id: opts.id || nextId('track'),
      name: opts.name || '軌道',
      type: opts.type || 'midi',
      instrument: opts.instrument || 'piano',
      clips: deepClone(opts.clips || []),
      volume: clamp(num(opts.volume, 0.8), 0, 1.5),
      pan: clamp(num(opts.pan, 0), -1, 1),
      mute: !!opts.mute,
      solo: !!opts.solo,
      armed: !!opts.armed,
      effects: deepClone(opts.effects || []),
      automation: deepClone(opts.automation || {}),
      color: opts.color || CLIP_COLORS[idCounter % CLIP_COLORS.length],
      height: num(opts.height, 64),
      collapsed: !!opts.collapsed,
      folderId: opts.folderId || null,
      outputId: opts.outputId || 'master',
      frozen: !!opts.frozen,
      takes: deepClone(opts.takes || []),
      compRegions: deepClone(opts.compRegions || [])
    };
  }
  function cloneTrack(track) { return deepClone(track); }
  function makeProject(opts) {
    opts = opts || {};
    return {
      id: opts.id || nextId('proj'),
      name: opts.name || '未命名專案',
      bpm: clamp(num(opts.bpm, 120), 20, 400),
      tempoMap: deepClone(opts.tempoMap || []),       // [{beat, bpm, curve}]
      timeSig: opts.timeSig || { num: 4, den: 4 },
      timeSigMap: deepClone(opts.timeSigMap || []),   // [{beat, num, den}]
      tracks: deepClone(opts.tracks || []),
      markers: deepClone(opts.markers || []),         // [{id, beat, name, kind}]
      sections: deepClone(opts.sections || []),       // [{id,name,startBeat,lengthBeats,repeats,color}]
      loop: opts.loop || { start: 0, end: 16, enabled: false },
      punch: opts.punch || { start: 0, end: 16, enabled: false },
      playheadBeat: num(opts.playheadBeat, 0),
      keyRoot: num(opts.keyRoot, 0),
      scaleId: opts.scaleId || 'major',
      sampleRate: num(opts.sampleRate, 48000),
      createdAt: opts.createdAt || Date.now(),
      modifiedAt: Date.now()
    };
  }
  function cloneProject(project) { return deepClone(project); }
  function beatsPerBar(project) {
    var ts = (project && project.timeSig) || { num: 4, den: 4 };
    return ts.num * (4 / ts.den);
  }
  function findTrack(project, trackId) {
    return (project.tracks || []).filter(function (t) { return t.id === trackId; })[0] || null;
  }
  function findClip(project, clipId) {
    var found = null;
    (project.tracks || []).forEach(function (track) {
      (track.clips || []).forEach(function (clip) {
        if (clip.id === clipId) found = { track: track, clip: clip };
      });
    });
    return found;
  }
  function projectEndBeat(project) {
    var end = 0;
    (project.tracks || []).forEach(function (track) {
      (track.clips || []).forEach(function (clip) {
        end = Math.max(end, clipEnd(clip));
      });
    });
    (project.sections || []).forEach(function (s) {
      end = Math.max(end, s.startBeat + s.lengthBeats);
    });
    return end;
  }
  function projectLengthBars(project) {
    return Math.ceil(projectEndBeat(project) / beatsPerBar(project));
  }

  // ---------- 碰撞偵測與放置解析 ----------
  function rangesOverlap(aStart, aEnd, bStart, bEnd) {
    return aStart < bEnd - 1e-9 && bStart < aEnd - 1e-9;
  }
  function clipsOverlap(a, b) {
    return rangesOverlap(a.startBeat, clipEnd(a), b.startBeat, clipEnd(b));
  }
  // 找出與 candidate（同軌）重疊的 clips。
  function findCollisions(track, candidate, ignoreId) {
    return (track.clips || []).filter(function (clip) {
      if (ignoreId && clip.id === ignoreId) return false;
      if (clip.id === candidate.id) return false;
      return clipsOverlap(clip, candidate);
    });
  }
  function trackHasOverlap(track) {
    var sorted = sortClips(track.clips || []);
    for (var i = 0; i < sorted.length - 1; i++) {
      if (clipEnd(sorted[i]) > sorted[i + 1].startBeat + 1e-9) return true;
    }
    return false;
  }
  function allCollisions(project) {
    var out = [];
    (project.tracks || []).forEach(function (track) {
      var sorted = sortClips(track.clips || []);
      for (var i = 0; i < sorted.length; i++) {
        for (var j = i + 1; j < sorted.length; j++) {
          if (clipsOverlap(sorted[i], sorted[j])) {
            out.push({ trackId: track.id, a: sorted[i].id, b: sorted[j].id });
          }
        }
      }
    });
    return out;
  }
  // 把 clip 放進軌道，依 mode 處理碰撞：
  // forbid=有碰撞就拒絕；overlap-trim=修剪/刪除被蓋住的舊 clip；push=把後面的往後推。
  // 回傳 {ok, track(新), placed, removed:[ids], trimmed:[ids], pushed:[ids], reason}
  function placeClip(track, clip, mode) {
    var next = cloneTrack(track);
    var placed = cloneClip(clip);
    placed.startBeat = Math.max(0, placed.startBeat);
    var collisions = findCollisions(next, placed, placed.id);
    var result = {
      ok: true, track: next, placed: placed,
      removed: [], trimmed: [], pushed: [], reason: null
    };
    if (!collisions.length) {
      next.clips = sortClips(next.clips.filter(function (c) {
        return c.id !== placed.id;
      }).concat([placed]));
      return result;
    }
    if (mode === 'forbid') {
      result.ok = false;
      result.reason = '與現有片段重疊';
      result.track = cloneTrack(track);
      return result;
    }
    if (mode === 'push') {
      var shiftEnd = clipEnd(placed);
      next.clips = next.clips.map(function (c) {
        if (c.id === placed.id) return c;
        var copy = cloneClip(c);
        if (copy.startBeat >= placed.startBeat - 1e-9 &&
            copy.startBeat < shiftEnd) {
          var delta = shiftEnd - copy.startBeat;
          copy.startBeat += delta;
          result.pushed.push(copy.id);
          shiftEnd = Math.max(shiftEnd, clipEnd(copy));
        }
        return copy;
      });
      // 連鎖推擠：重複掃描直到無重疊（上限保護）
      for (var iter = 0; iter < 100; iter++) {
        var sorted = sortClips(next.clips.concat([placed]));
        var changed = false;
        for (var i = 0; i < sorted.length - 1; i++) {
          var a = sorted[i], b = sorted[i + 1];
          if (b.id === placed.id) continue;
          if (clipEnd(a) > b.startBeat + 1e-9) {
            var target = next.clips.filter(function (c) { return c.id === b.id; })[0];
            if (target) {
              target.startBeat = clipEnd(a);
              if (result.pushed.indexOf(target.id) < 0) result.pushed.push(target.id);
              changed = true;
            }
          }
        }
        if (!changed) break;
      }
      next.clips = sortClips(next.clips.filter(function (c) {
        return c.id !== placed.id;
      }).concat([placed]));
      return result;
    }
    // overlap-trim（預設）
    var pStart = placed.startBeat, pEnd = clipEnd(placed);
    next.clips = next.clips.filter(function (c) {
      if (c.id === placed.id) return false;
      var cStart = c.startBeat, cEnd = clipEnd(c);
      if (!rangesOverlap(cStart, cEnd, pStart, pEnd)) return true;
      if (cStart >= pStart && cEnd <= pEnd) {
        result.removed.push(c.id);
        return false;
      }
      if (cStart < pStart && cEnd > pEnd) {
        // 被完全跨越：截成前段（後段丟棄，記錄 trimmed）
        c.lengthBeats = Math.max(0.01, (pStart - cStart) /
          Math.max(1, c.loopCount || 1));
        result.trimmed.push(c.id);
        return true;
      }
      if (cStart < pStart) {
        c.lengthBeats = Math.max(0.01, (pStart - cStart) /
          Math.max(1, c.loopCount || 1));
        result.trimmed.push(c.id);
        return true;
      }
      // cStart 在 placed 內、cEnd 在其後：往後修剪開頭
      var cut = pEnd - cStart;
      c.offsetBeats = (c.offsetBeats || 0) + cut;
      c.startBeat = pEnd;
      c.lengthBeats = Math.max(0.01, c.lengthBeats - cut);
      result.trimmed.push(c.id);
      return true;
    });
    next.clips = sortClips(next.clips.concat([placed]));
    return result;
  }
  function addClipToProject(project, trackId, clip, mode) {
    var next = cloneProject(project);
    var track = findTrack(next, trackId);
    if (!track) return { ok: false, project: project, reason: '找不到軌道' };
    var placed = placeClip(track, clip, mode || 'overlap-trim');
    if (!placed.ok) return { ok: false, project: project, reason: placed.reason };
    var idx = next.tracks.indexOf(track);
    next.tracks[idx] = placed.track;
    next.modifiedAt = Date.now();
    return { ok: true, project: next, placed: placed.placed, detail: placed };
  }
  function removeClip(project, clipId) {
    var next = cloneProject(project);
    var removed = false;
    next.tracks.forEach(function (track) {
      var before = track.clips.length;
      track.clips = track.clips.filter(function (c) { return c.id !== clipId; });
      if (track.clips.length !== before) removed = true;
    });
    return { project: next, removed: removed };
  }
  function moveClip(project, clipId, toTrackId, toBeat, mode) {
    var found = findClip(project, clipId);
    if (!found) return { ok: false, project: project, reason: '找不到片段' };
    var without = removeClip(project, clipId).project;
    var moved = cloneClip(found.clip);
    moved.startBeat = Math.max(0, toBeat);
    return addClipToProject(without, toTrackId || found.track.id, moved, mode);
  }
  function duplicateClip(project, clipId, offsetBeats, toTrackId, mode) {
    var found = findClip(project, clipId);
    if (!found) return { ok: false, project: project, reason: '找不到片段' };
    var copy = cloneClip(found.clip);
    copy.id = nextId('clip');
    copy.name = found.clip.name + ' 複本';
    copy.startBeat = Math.max(0, found.clip.startBeat +
      num(offsetBeats, clipDuration(found.clip)));
    return addClipToProject(project, toTrackId || found.track.id, copy, mode);
  }
  // 找軌道上第一個能容納 lengthBeats 的空位（從 fromBeat 起）。
  function findFreeSlot(track, lengthBeats, fromBeat, gridBeats) {
    var grid = num(gridBeats, 0.25);
    var sorted = sortClips(track.clips || []);
    var candidate = Math.max(0, num(fromBeat, 0));
    for (var guard = 0; guard < 10000; guard++) {
      var probe = { id: '__probe', startBeat: candidate, lengthBeats: lengthBeats, loopCount: 1 };
      var hit = sorted.filter(function (c) { return clipsOverlap(c, probe); })[0];
      if (!hit) return candidate;
      candidate = Math.ceil(clipEnd(hit) / grid) * grid;
    }
    return candidate;
  }
  function gapsInTrack(track, fromBeat, toBeat) {
    var sorted = sortClips(track.clips || []);
    var gaps = [];
    var cursor = num(fromBeat, 0);
    var limit = toBeat == null ? Infinity : toBeat;
    sorted.forEach(function (clip) {
      if (clip.startBeat > cursor && cursor < limit) {
        gaps.push({
          start: cursor,
          end: Math.min(clip.startBeat, limit),
          length: Math.min(clip.startBeat, limit) - cursor
        });
      }
      cursor = Math.max(cursor, clipEnd(clip));
    });
    if (cursor < limit && isFinite(limit)) {
      gaps.push({ start: cursor, end: limit, length: limit - cursor });
    }
    return gaps.filter(function (g) { return g.length > 1e-9; });
  }

  // ---------- Clip 編輯：切割 / 合併 / 修剪 / 迴圈 / 淡入淡出 ----------
  // 在絕對拍 atBeat 切割 clip；回傳 {left, right} 或 null（切點不在 clip 內）。
  function splitClip(clip, atBeat) {
    var start = clip.startBeat, end = clipEnd(clip);
    if (atBeat <= start + 1e-9 || atBeat >= end - 1e-9) return null;
    var rel = atBeat - start; // 相對 clip 起點（含 loop 展開）
    var loopLen = clip.lengthBeats;
    var left = cloneClip(clip);
    var right = cloneClip(clip);
    right.id = nextId('clip');
    right.name = clip.name + ' (2)';
    if (rel < loopLen) {
      // 切在第一圈內
      left.lengthBeats = rel;
      left.loopCount = 1;
      right.startBeat = atBeat;
      right.offsetBeats = (clip.offsetBeats || 0) + rel;
      right.lengthBeats = loopLen - rel;
      right.loopCount = Math.max(1, clip.loopCount || 1);
      right.notes = (clip.notes || []).filter(function (n) {
        return n.start >= rel - 1e-9;
      }).map(function (n) {
        var c = deepClone(n);
        c.id = nextId('n');
        c.start = n.start - rel;
        return c;
      });
      left.notes = (clip.notes || []).filter(function (n) {
        return n.start < rel - 1e-9;
      }).map(function (n) {
        var c = deepClone(n);
        if (n.start + n.length > rel) c.length = rel - n.start;
        return c;
      });
    } else {
      // 切在 loop 展開區：左段保留完整圈數+餘，右段從該圈相對位置開始
      var fullLoops = Math.floor(rel / loopLen);
      var rem = rel - fullLoops * loopLen;
      left.loopCount = Math.max(1, fullLoops);
      if (rem > 1e-9) {
        // 左段以「長度縮短的單圈」近似尾巴，另記 tailBeats
        left.tailBeats = rem;
      }
      right.startBeat = atBeat;
      right.offsetBeats = (clip.offsetBeats || 0) + rem;
      right.lengthBeats = loopLen - rem;
      var remaining = end - atBeat;
      right.loopCount = Math.max(1, Math.round(remaining / right.lengthBeats));
      right.notes = (clip.notes || []).filter(function (n) {
        return n.start >= rem - 1e-9;
      }).map(function (n) {
        var c = deepClone(n);
        c.id = nextId('n');
        c.start = n.start - rem;
        return c;
      });
    }
    left.fadeOutBeats = 0;
    right.fadeInBeats = 0;
    return { left: left, right: right };
  }
  function splitClipInProject(project, clipId, atBeat) {
    var found = findClip(project, clipId);
    if (!found) return { ok: false, project: project, reason: '找不到片段' };
    var parts = splitClip(found.clip, atBeat);
    if (!parts) return { ok: false, project: project, reason: '切點不在片段內' };
    var next = cloneProject(project);
    var track = findTrack(next, found.track.id);
    track.clips = sortClips(track.clips.filter(function (c) {
      return c.id !== clipId;
    }).concat([parts.left, parts.right]));
    return { ok: true, project: next, left: parts.left, right: parts.right };
  }
  // 合併相鄰 clips（同軌）：內容音符依偏移併入，空隙保留。
  function mergeClips(clips) {
    if (!clips || !clips.length) return null;
    var sorted = sortClips(clips);
    var start = sorted[0].startBeat;
    var end = Math.max.apply(null, sorted.map(clipEnd));
    var notes = [];
    sorted.forEach(function (clip) {
      var loops = Math.max(1, clip.loopCount || 1);
      for (var l = 0; l < loops; l++) {
        var offset = clip.startBeat - start + l * clip.lengthBeats;
        (clip.notes || []).forEach(function (n) {
          var c = deepClone(n);
          c.id = nextId('n');
          c.start = offset + n.start;
          notes.push(c);
        });
      }
    });
    var merged = makeClip({
      name: sorted[0].name + '（合併）',
      startBeat: start,
      lengthBeats: end - start,
      notes: notes,
      color: sorted[0].color
    });
    return merged;
  }
  function mergeClipsInProject(project, clipIds) {
    var found = (clipIds || []).map(function (id) { return findClip(project, id); })
      .filter(Boolean);
    if (found.length < 2) return { ok: false, project: project, reason: '需要至少兩個片段' };
    var trackId = found[0].track.id;
    if (!found.every(function (f) { return f.track.id === trackId; })) {
      return { ok: false, project: project, reason: '片段不在同一軌' };
    }
    var merged = mergeClips(found.map(function (f) { return f.clip; }));
    var next = cloneProject(project);
    var track = findTrack(next, trackId);
    var idSet = {};
    clipIds.forEach(function (id) { idSet[id] = true; });
    track.clips = sortClips(track.clips.filter(function (c) {
      return !idSet[c.id];
    }).concat([merged]));
    return { ok: true, project: next, merged: merged };
  }
  // 修剪：edge=left 改起點（內容偏移同步），right 改長度。delta 為拍。
  function trimClip(clip, edge, delta, opts) {
    opts = opts || {};
    var next = cloneClip(clip);
    var minLen = num(opts.minLength, 0.25);
    if (edge === 'left') {
      var applied = clamp(delta, -clip.startBeat,
        clip.lengthBeats * Math.max(1, clip.loopCount || 1) - minLen);
      next.startBeat = clip.startBeat + applied;
      next.offsetBeats = Math.max(0, (clip.offsetBeats || 0) + applied);
      if (applied > 0) {
        // 往右修剪：內容長度縮短（單圈近似）
        next.lengthBeats = Math.max(minLen, clip.lengthBeats - applied);
        next.notes = (clip.notes || []).filter(function (n) {
          return n.start >= applied - 1e-9;
        }).map(function (n) {
          var c = deepClone(n);
          c.start = n.start - applied;
          return c;
        });
      }
      next.fadeInBeats = Math.min(next.fadeInBeats || 0, next.lengthBeats);
    } else {
      var total = clip.lengthBeats * Math.max(1, clip.loopCount || 1);
      var newTotal = Math.max(minLen, total + delta);
      if (opts.loopExtend) {
        // 迴圈延伸：長度不變，圈數依總長調整
        next.loopCount = Math.max(1, Math.round(newTotal / clip.lengthBeats));
      } else {
        next.loopCount = 1;
        next.lengthBeats = newTotal;
        next.notes = (clip.notes || []).filter(function (n) {
          return n.start < newTotal;
        }).map(function (n) {
          var c = deepClone(n);
          if (n.start + n.length > newTotal) c.length = newTotal - n.start;
          return c;
        });
      }
      next.fadeOutBeats = Math.min(next.fadeOutBeats || 0, next.lengthBeats);
    }
    return next;
  }
  function setLoopCount(clip, loops) {
    var next = cloneClip(clip);
    next.loopCount = clamp(Math.round(loops), 1, 256);
    return next;
  }
  // 展開 loop 成單一長 clip（bounce 內容）。
  function flattenLoop(clip) {
    var loops = Math.max(1, clip.loopCount || 1);
    if (loops === 1) return cloneClip(clip);
    var notes = [];
    for (var l = 0; l < loops; l++) {
      (clip.notes || []).forEach(function (n) {
        var c = deepClone(n);
        c.id = nextId('n');
        c.start = n.start + l * clip.lengthBeats;
        notes.push(c);
      });
    }
    var flat = cloneClip(clip);
    flat.notes = notes;
    flat.lengthBeats = clip.lengthBeats * loops;
    flat.loopCount = 1;
    return flat;
  }
  // 時間拉伸：音符時間與長度乘 ratio。
  function stretchClip(clip, ratio) {
    var r = clamp(num(ratio, 1), 0.1, 10);
    var next = cloneClip(clip);
    next.lengthBeats = clip.lengthBeats * r;
    next.stretchRatio = (clip.stretchRatio || 1) * r;
    next.notes = (clip.notes || []).map(function (n) {
      var c = deepClone(n);
      c.start = n.start * r;
      c.length = n.length * r;
      return c;
    });
    return next;
  }
  function reverseClip(clip) {
    var next = cloneClip(clip);
    var len = clip.lengthBeats;
    next.notes = (clip.notes || []).map(function (n) {
      var c = deepClone(n);
      c.start = len - (n.start + n.length);
      return c;
    }).sort(function (a, b) { return a.start - b.start; });
    next.reversed = !clip.reversed;
    return next;
  }
  function transposeClip(clip, semitones) {
    var next = cloneClip(clip);
    next.transpose = (clip.transpose || 0) + semitones;
    next.notes = (clip.notes || []).map(function (n) {
      var c = deepClone(n);
      c.pitch = clamp(Math.round(n.pitch + semitones), 0, 127);
      return c;
    });
    return next;
  }
  function setClipGain(clip, gainDb) {
    var next = cloneClip(clip);
    next.gainDb = clamp(num(gainDb, 0), -48, 24);
    return next;
  }
  function setClipFades(clip, fadeInBeats, fadeOutBeats, curve) {
    var next = cloneClip(clip);
    var maxFade = clipDuration(clip);
    next.fadeInBeats = clamp(num(fadeInBeats, 0), 0, maxFade);
    next.fadeOutBeats = clamp(num(fadeOutBeats, 0), 0, maxFade - next.fadeInBeats);
    if (curve) next.fadeCurve = curve;
    return next;
  }
  var FADE_CURVES = {
    linear: { label: '線性', fn: function (t) { return t; } },
    equalPower: { label: '等功率', fn: function (t) { return Math.sin(t * Math.PI / 2); } },
    equalGain: { label: '等增益', fn: function (t) { return t; } },
    exponential: { label: '指數', fn: function (t) { return t * t; } },
    logarithmic: { label: '對數', fn: function (t) { return Math.sqrt(t); } },
    sCurve: { label: 'S 曲線', fn: function (t) { return t * t * (3 - 2 * t); } }
  };
  function fadeCurveList() {
    return Object.keys(FADE_CURVES).map(function (k) {
      return { id: k, label: FADE_CURVES[k].label };
    });
  }
  // clip 在絕對拍處的增益倍率（淡入淡出 × clip gain × 包絡）。
  function clipGainAt(clip, absBeat) {
    var rel = absBeat - clip.startBeat;
    var total = clipDuration(clip);
    if (rel < 0 || rel > total) return 0;
    var g = Math.pow(10, (clip.gainDb || 0) / 20);
    var curve = FADE_CURVES[clip.fadeCurve] || FADE_CURVES.equalPower;
    if (clip.fadeInBeats > 0 && rel < clip.fadeInBeats) {
      g *= curve.fn(clamp(rel / clip.fadeInBeats, 0, 1));
    }
    if (clip.fadeOutBeats > 0 && rel > total - clip.fadeOutBeats) {
      g *= curve.fn(clamp((total - rel) / clip.fadeOutBeats, 0, 1));
    }
    g *= Math.pow(10, gainEnvelopeDbAt(clip, rel) / 20);
    return g;
  }
  // 交叉淡化：相鄰兩 clip 重疊區自動設 fade。
  function crossfadeClips(clipA, clipB, curve) {
    var overlap = clipEnd(clipA) - clipB.startBeat;
    if (overlap <= 0) return { a: cloneClip(clipA), b: cloneClip(clipB), overlap: 0 };
    var a = setClipFades(clipA, clipA.fadeInBeats, overlap, curve);
    var b = setClipFades(clipB, overlap, clipB.fadeOutBeats, curve);
    return { a: a, b: b, overlap: overlap };
  }

  // ---------- Clip 增益包絡 ----------
  function sortEnvelope(points) {
    return (points || []).slice().sort(function (a, b) { return a.beat - b.beat; });
  }
  function addGainPoint(clip, beat, db, curve) {
    var next = cloneClip(clip);
    next.gainEnvelope = sortEnvelope((next.gainEnvelope || []).concat([{
      id: nextId('gp'),
      beat: clamp(beat, 0, clipDuration(clip)),
      db: clamp(num(db, 0), -48, 24),
      curve: curve || 'linear'
    }]));
    return next;
  }
  function moveGainPoint(clip, pointId, beat, db) {
    var next = cloneClip(clip);
    next.gainEnvelope = sortEnvelope((next.gainEnvelope || []).map(function (p) {
      if (p.id !== pointId) return p;
      return {
        id: p.id,
        beat: clamp(beat, 0, clipDuration(clip)),
        db: clamp(num(db, p.db), -48, 24),
        curve: p.curve
      };
    }));
    return next;
  }
  function deleteGainPoint(clip, pointId) {
    var next = cloneClip(clip);
    next.gainEnvelope = (next.gainEnvelope || []).filter(function (p) {
      return p.id !== pointId;
    });
    return next;
  }
  function gainEnvelopeDbAt(clip, relBeat) {
    var pts = sortEnvelope(clip.gainEnvelope || []);
    if (!pts.length) return 0;
    if (relBeat <= pts[0].beat) return pts[0].db;
    if (relBeat >= pts[pts.length - 1].beat) return pts[pts.length - 1].db;
    for (var i = 0; i < pts.length - 1; i++) {
      var a = pts[i], b = pts[i + 1];
      if (relBeat >= a.beat && relBeat <= b.beat) {
        var t = (relBeat - a.beat) / Math.max(1e-9, b.beat - a.beat);
        if (a.curve === 'step') return a.db;
        if (a.curve === 'exp') t = t * t;
        if (a.curve === 'log') t = Math.sqrt(t);
        if (a.curve === 'sCurve') t = t * t * (3 - 2 * t);
        return lerp(a.db, b.db, t);
      }
    }
    return 0;
  }
  function sampleGainEnvelope(clip, samples) {
    var total = clipDuration(clip);
    var count = Math.max(2, Math.round(num(samples, 64)));
    var out = [];
    for (var i = 0; i < count; i++) {
      var beat = total * i / (count - 1);
      out.push({ beat: beat, gain: clipGainAt(clip, clip.startBeat + beat) });
    }
    return out;
  }

  // ---------- 區域選取（跨軌） ----------
  // region = {startBeat, endBeat, trackIds:null=全部}
  function makeRegion(startBeat, endBeat, trackIds) {
    return {
      startBeat: Math.min(startBeat, endBeat),
      endBeat: Math.max(startBeat, endBeat),
      trackIds: trackIds ? trackIds.slice() : null
    };
  }
  function regionLength(region) { return region.endBeat - region.startBeat; }
  function clipsInRegion(project, region, mode) {
    var out = [];
    (project.tracks || []).forEach(function (track) {
      if (region.trackIds && region.trackIds.indexOf(track.id) < 0) return;
      (track.clips || []).forEach(function (clip) {
        var inside = mode === 'contain'
          ? (clip.startBeat >= region.startBeat && clipEnd(clip) <= region.endBeat)
          : rangesOverlap(clip.startBeat, clipEnd(clip),
              region.startBeat, region.endBeat);
        if (inside) out.push({ trackId: track.id, clip: clip });
      });
    });
    return out;
  }
  function regionStats(project, region) {
    var hits = clipsInRegion(project, region);
    var noteCount = 0;
    hits.forEach(function (h) {
      noteCount += (h.clip.notes || []).length *
        Math.max(1, h.clip.loopCount || 1);
    });
    return {
      clipCount: hits.length,
      trackCount: Object.keys(hits.reduce(function (acc, h) {
        acc[h.trackId] = true; return acc;
      }, {})).length,
      noteCount: noteCount,
      lengthBeats: regionLength(region),
      bars: regionLength(region) / beatsPerBar(project)
    };
  }
  // 複製區域內容（相對座標），供貼上。
  function copyRegion(project, region) {
    var items = clipsInRegion(project, region).map(function (h) {
      var clip = cloneClip(h.clip);
      // 裁切到區域邊界
      if (clip.startBeat < region.startBeat) {
        var cut = region.startBeat - clip.startBeat;
        clip = trimClip(clip, 'left', cut);
      }
      if (clipEnd(clip) > region.endBeat) {
        clip = trimClip(clip, 'right', region.endBeat - clipEnd(clip));
      }
      clip.startBeat -= region.startBeat;
      return { trackId: h.trackId, clip: clip };
    });
    return {
      kind: 'timeline-region',
      lengthBeats: regionLength(region),
      items: items
    };
  }
  function pasteRegion(project, clipboard, atBeat, trackOffset, mode) {
    if (!clipboard || !clipboard.items) {
      return { ok: false, project: project, reason: '剪貼簿為空' };
    }
    var next = cloneProject(project);
    var trackIndex = {};
    next.tracks.forEach(function (t, i) { trackIndex[t.id] = i; });
    var pasted = [];
    clipboard.items.forEach(function (item) {
      var srcIdx = trackIndex[item.trackId];
      if (srcIdx == null) return;
      var dstIdx = clamp(srcIdx + num(trackOffset, 0), 0, next.tracks.length - 1);
      var clip = cloneClip(item.clip);
      clip.id = nextId('clip');
      clip.startBeat = Math.max(0, atBeat + item.clip.startBeat);
      var placed = placeClip(next.tracks[dstIdx], clip, mode || 'overlap-trim');
      if (placed.ok) {
        next.tracks[dstIdx] = placed.track;
        pasted.push(clip.id);
      }
    });
    return { ok: true, project: next, pasted: pasted };
  }
  // 刪除區域內容：跨界 clip 切割保留區外部分。
  function deleteRegion(project, region) {
    var next = cloneProject(project);
    var removed = 0;
    next.tracks.forEach(function (track) {
      if (region.trackIds && region.trackIds.indexOf(track.id) < 0) return;
      var kept = [];
      (track.clips || []).forEach(function (clip) {
        if (!rangesOverlap(clip.startBeat, clipEnd(clip),
            region.startBeat, region.endBeat)) {
          kept.push(clip);
          return;
        }
        removed++;
        if (clip.startBeat < region.startBeat) {
          kept.push(trimClip(clip, 'right', region.startBeat - clipEnd(clip)));
        }
        if (clipEnd(clip) > region.endBeat) {
          var tail = trimClip(clip, 'left', region.endBeat - clip.startBeat);
          tail.id = nextId('clip');
          kept.push(tail);
        }
      });
      track.clips = sortClips(kept);
    });
    return { project: next, removed: removed };
  }
  function silenceRegion(project, region) {
    // 與 deleteRegion 相同但保留時間（不 ripple），命名供 UI 對應「靜音區域」
    return deleteRegion(project, region);
  }

  // ---------- Ripple 編輯 / 插入時間 / 複製段落 ----------
  function shiftClipsAfter(project, fromBeat, delta, trackIds) {
    var next = cloneProject(project);
    next.tracks.forEach(function (track) {
      if (trackIds && trackIds.indexOf(track.id) < 0) return;
      track.clips = sortClips((track.clips || []).map(function (clip) {
        var c = cloneClip(clip);
        if (c.startBeat >= fromBeat - 1e-9) {
          c.startBeat = Math.max(0, c.startBeat + delta);
        }
        return c;
      }));
    });
    next.markers = (next.markers || []).map(function (m) {
      var c = deepClone(m);
      if (c.beat >= fromBeat) c.beat = Math.max(0, c.beat + delta);
      return c;
    });
    next.sections = (next.sections || []).map(function (s) {
      var c = deepClone(s);
      if (c.startBeat >= fromBeat) c.startBeat = Math.max(0, c.startBeat + delta);
      return c;
    });
    return next;
  }
  // Ripple 刪除：刪區域並把後面全部往前拉。
  function rippleDelete(project, region) {
    var deleted = deleteRegion(project, region).project;
    var len = regionLength(region);
    var shifted = shiftClipsAfter(deleted, region.endBeat, -len, region.trackIds);
    return { project: shifted, removedBeats: len };
  }
  // 插入空白時間：atBeat 後全部往後推（跨界 clip 切割）。
  function insertTime(project, atBeat, lengthBeats, trackIds) {
    var region = makeRegion(atBeat, atBeat, trackIds);
    var split = deleteRegion(project, region).project; // 零長區域不刪東西
    // 跨界 clip 需切割：左段留、右段跟著推
    split.tracks.forEach(function (track) {
      if (trackIds && trackIds.indexOf(track.id) < 0) return;
      var out = [];
      (track.clips || []).forEach(function (clip) {
        if (clip.startBeat < atBeat && clipEnd(clip) > atBeat) {
          var parts = splitClip(clip, atBeat);
          if (parts) {
            out.push(parts.left);
            parts.right.startBeat += lengthBeats;
            out.push(parts.right);
            return;
          }
        }
        var c = cloneClip(clip);
        if (c.startBeat >= atBeat) c.startBeat += lengthBeats;
        out.push(c);
      });
      track.clips = sortClips(out);
    });
    split.markers = (split.markers || []).map(function (m) {
      var c = deepClone(m);
      if (c.beat >= atBeat) c.beat += lengthBeats;
      return c;
    });
    split.sections = (split.sections || []).map(function (s) {
      var c = deepClone(s);
      if (c.startBeat >= atBeat) c.startBeat += lengthBeats;
      return c;
    });
    return { project: split, insertedBeats: lengthBeats };
  }
  // 複製段落到其後（或指定位置），可 ripple 推開後續內容。
  function duplicateSection(project, region, opts) {
    opts = opts || {};
    var clip = copyRegion(project, region);
    var len = regionLength(region);
    var destBeat = opts.atBeat == null ? region.endBeat : opts.atBeat;
    var base = project;
    if (opts.ripple) {
      base = insertTime(project, destBeat, len, region.trackIds).project;
    }
    var pasted = pasteRegion(base, clip, destBeat, 0, opts.mode || 'overlap-trim');
    return { project: pasted.project, pasted: pasted.pasted, lengthBeats: len };
  }
  // 把區域內容重複 N 次接續排列。
  function repeatRegion(project, region, times, opts) {
    opts = opts || {};
    var len = regionLength(region);
    var clip = copyRegion(project, region);
    var current = project;
    if (opts.ripple) {
      current = insertTime(project, region.endBeat, len * times,
        region.trackIds).project;
    }
    var allPasted = [];
    for (var i = 1; i <= times; i++) {
      var r = pasteRegion(current, clip, region.startBeat + len * i, 0,
        opts.mode || 'overlap-trim');
      current = r.project;
      allPasted = allPasted.concat(r.pasted);
    }
    return { project: current, pasted: allPasted };
  }
  // 依小節對齊區域（吸附到小節邊界）。
  function snapRegionToBars(project, region) {
    var bpb = beatsPerBar(project);
    return makeRegion(
      Math.floor(region.startBeat / bpb) * bpb,
      Math.ceil(region.endBeat / bpb) * bpb,
      region.trackIds);
  }

  // ---------- 標記與段落（Markers / Sections） ----------
  var SECTION_KINDS = [
    { id: 'intro', label: '前奏', color: '#90a4ae' },
    { id: 'verse', label: '主歌', color: '#4da3ff' },
    { id: 'preChorus', label: '導歌', color: '#4dd0e1' },
    { id: 'chorus', label: '副歌', color: '#ff7a59' },
    { id: 'postChorus', label: '副歌後段', color: '#ffb74d' },
    { id: 'bridge', label: '橋段', color: '#c792ea' },
    { id: 'breakdown', label: '間奏', color: '#7986cb' },
    { id: 'build', label: '堆疊', color: '#ffd166' },
    { id: 'drop', label: 'Drop', color: '#ff6b9d' },
    { id: 'solo', label: '獨奏', color: '#6ee7a0' },
    { id: 'outro', label: '尾奏', color: '#a1887f' },
    { id: 'custom', label: '自訂', color: '#bdbdbd' }
  ];
  function sectionKindList() {
    return SECTION_KINDS.map(function (s) {
      return { id: s.id, label: s.label, color: s.color };
    });
  }
  function sectionKind(kind) {
    return SECTION_KINDS.filter(function (s) { return s.id === kind; })[0] ||
      SECTION_KINDS[SECTION_KINDS.length - 1];
  }
  function addMarker(project, beat, name, kind) {
    var next = cloneProject(project);
    var marker = {
      id: nextId('marker'),
      beat: Math.max(0, beat),
      name: name || '標記',
      kind: kind || 'custom',
      color: sectionKind(kind).color
    };
    next.markers = (next.markers || []).concat([marker])
      .sort(function (a, b) { return a.beat - b.beat; });
    return { project: next, marker: marker };
  }
  function moveMarker(project, markerId, beat) {
    var next = cloneProject(project);
    next.markers = (next.markers || []).map(function (m) {
      var c = deepClone(m);
      if (c.id === markerId) c.beat = Math.max(0, beat);
      return c;
    }).sort(function (a, b) { return a.beat - b.beat; });
    return next;
  }
  function renameMarker(project, markerId, name) {
    var next = cloneProject(project);
    next.markers = (next.markers || []).map(function (m) {
      var c = deepClone(m);
      if (c.id === markerId) c.name = name;
      return c;
    });
    return next;
  }
  function deleteMarker(project, markerId) {
    var next = cloneProject(project);
    next.markers = (next.markers || []).filter(function (m) {
      return m.id !== markerId;
    });
    return next;
  }
  function markerAt(project, beat) {
    var candidates = (project.markers || []).filter(function (m) {
      return m.beat <= beat + 1e-9;
    }).sort(function (a, b) { return b.beat - a.beat; });
    return candidates[0] || null;
  }
  function nextMarker(project, beat) {
    var candidates = (project.markers || []).filter(function (m) {
      return m.beat > beat + 1e-9;
    }).sort(function (a, b) { return a.beat - b.beat; });
    return candidates[0] || null;
  }
  function prevMarker(project, beat) {
    var candidates = (project.markers || []).filter(function (m) {
      return m.beat < beat - 1e-9;
    }).sort(function (a, b) { return b.beat - a.beat; });
    return candidates[0] || null;
  }
  function addSection(project, opts) {
    opts = opts || {};
    var next = cloneProject(project);
    var kind = sectionKind(opts.kind || 'custom');
    var section = {
      id: nextId('section'),
      name: opts.name || kind.label,
      kind: kind.id,
      startBeat: Math.max(0, num(opts.startBeat, 0)),
      lengthBeats: Math.max(0.25, num(opts.lengthBeats, beatsPerBar(project) * 4)),
      repeats: clamp(Math.round(num(opts.repeats, 1)), 1, 64),
      color: opts.color || kind.color
    };
    next.sections = (next.sections || []).concat([section])
      .sort(function (a, b) { return a.startBeat - b.startBeat; });
    return { project: next, section: section };
  }
  function updateSection(project, sectionId, patch) {
    var next = cloneProject(project);
    next.sections = (next.sections || []).map(function (s) {
      if (s.id !== sectionId) return s;
      var c = Object.assign(deepClone(s), patch || {});
      c.startBeat = Math.max(0, c.startBeat);
      c.lengthBeats = Math.max(0.25, c.lengthBeats);
      c.repeats = clamp(Math.round(c.repeats || 1), 1, 64);
      return c;
    }).sort(function (a, b) { return a.startBeat - b.startBeat; });
    return next;
  }
  function deleteSection(project, sectionId) {
    var next = cloneProject(project);
    next.sections = (next.sections || []).filter(function (s) {
      return s.id !== sectionId;
    });
    return next;
  }
  function sectionAt(project, beat) {
    return (project.sections || []).filter(function (s) {
      return beat >= s.startBeat && beat < s.startBeat + s.lengthBeats;
    })[0] || null;
  }
  function sortSections(project) {
    return (project.sections || []).slice()
      .sort(function (a, b) { return a.startBeat - b.startBeat; });
  }
  // 段落編排展開：依 sections 順序與 repeats，把內容攤平成線性時間軸。
  // 回傳 {clipsByTrack:{trackId:[clip]}, totalBeats, timeline:[{section,repeat,startBeat,endBeat}]}
  function expandArrangement(project) {
    var sections = sortSections(project);
    var clipsByTrack = {};
    (project.tracks || []).forEach(function (t) { clipsByTrack[t.id] = []; });
    var timeline = [];
    var cursor = 0;
    if (!sections.length) {
      // 無段落：原樣輸出
      (project.tracks || []).forEach(function (track) {
        clipsByTrack[track.id] = (track.clips || []).map(cloneClip);
      });
      return {
        clipsByTrack: clipsByTrack,
        totalBeats: projectEndBeat(project),
        timeline: []
      };
    }
    sections.forEach(function (section) {
      var region = makeRegion(section.startBeat,
        section.startBeat + section.lengthBeats);
      var content = copyRegion(project, region);
      for (var r = 0; r < section.repeats; r++) {
        timeline.push({
          sectionId: section.id, name: section.name, kind: section.kind,
          repeat: r + 1, repeats: section.repeats,
          startBeat: cursor, endBeat: cursor + section.lengthBeats,
          sourceStartBeat: section.startBeat
        });
        content.items.forEach(function (item) {
          var clip = cloneClip(item.clip);
          clip.id = nextId('clip');
          clip.startBeat = cursor + item.clip.startBeat;
          clip.sourceSectionId = section.id;
          if (clipsByTrack[item.trackId]) clipsByTrack[item.trackId].push(clip);
        });
        cursor += section.lengthBeats;
      }
    });
    Object.keys(clipsByTrack).forEach(function (id) {
      clipsByTrack[id] = sortClips(clipsByTrack[id]);
    });
    return { clipsByTrack: clipsByTrack, totalBeats: cursor, timeline: timeline };
  }
  // 把展開結果寫回成新 project（flatten arrangement）。
  function flattenArrangement(project) {
    var expanded = expandArrangement(project);
    var next = cloneProject(project);
    next.tracks.forEach(function (track) {
      track.clips = expanded.clipsByTrack[track.id] || [];
    });
    next.sections = expanded.timeline.map(function (seg) {
      return {
        id: nextId('section'), name: seg.name, kind: seg.kind,
        startBeat: seg.startBeat,
        lengthBeats: seg.endBeat - seg.startBeat,
        repeats: 1, color: sectionKind(seg.kind).color
      };
    });
    return { project: next, totalBeats: expanded.totalBeats };
  }
  // 常用歌曲結構模板（以小節計）。
  var SONG_FORMS = {
    pop: {
      label: '流行歌（前奏-主歌-副歌×2-橋段-副歌-尾奏）',
      parts: [['intro', 4], ['verse', 8], ['chorus', 8], ['verse', 8],
        ['chorus', 8], ['bridge', 8], ['chorus', 8], ['outro', 4]]
    },
    edm: {
      label: 'EDM（Intro-Build-Drop-Break-Build-Drop-Outro）',
      parts: [['intro', 8], ['build', 8], ['drop', 16], ['breakdown', 8],
        ['build', 8], ['drop', 16], ['outro', 8]]
    },
    blues: {
      label: '藍調（12 小節 ×4）',
      parts: [['verse', 12], ['verse', 12], ['solo', 12], ['verse', 12]]
    },
    aaba: {
      label: 'AABA（爵士標準曲）',
      parts: [['verse', 8], ['verse', 8], ['bridge', 8], ['verse', 8]]
    }
  };
  function songFormList() {
    return Object.keys(SONG_FORMS).map(function (k) {
      return { id: k, label: SONG_FORMS[k].label };
    });
  }
  function applySongForm(project, formId, startBeat) {
    var form = SONG_FORMS[formId] || SONG_FORMS.pop;
    var bpb = beatsPerBar(project);
    var next = cloneProject(project);
    next.sections = [];
    var cursor = num(startBeat, 0);
    var counts = {};
    form.parts.forEach(function (part) {
      var kind = sectionKind(part[0]);
      counts[part[0]] = (counts[part[0]] || 0) + 1;
      next.sections.push({
        id: nextId('section'),
        name: kind.label + ' ' + counts[part[0]],
        kind: part[0],
        startBeat: cursor,
        lengthBeats: part[1] * bpb,
        repeats: 1,
        color: kind.color
      });
      cursor += part[1] * bpb;
    });
    return { project: next, totalBeats: cursor };
  }
  function arrangementSummary(project) {
    var expanded = expandArrangement(project);
    var bpb = beatsPerBar(project);
    return {
      sections: sortSections(project).map(function (s) {
        return {
          name: s.name, kind: s.kind,
          startBar: Math.floor(s.startBeat / bpb) + 1,
          bars: s.lengthBeats / bpb, repeats: s.repeats
        };
      }),
      totalBeats: expanded.totalBeats,
      totalBars: expanded.totalBeats / bpb,
      markers: (project.markers || []).length
    };
  }

  // ---------- 速度軌 / 拍號軌 ----------
  function sortTempoMap(map) {
    return (map || []).slice().sort(function (a, b) { return a.beat - b.beat; });
  }
  function addTempoPoint(project, beat, bpm, curve) {
    var next = cloneProject(project);
    var point = {
      id: nextId('tempo'),
      beat: Math.max(0, beat),
      bpm: clamp(num(bpm, 120), 20, 400),
      curve: curve || 'step' // step | linear（漸快/漸慢）
    };
    next.tempoMap = sortTempoMap((next.tempoMap || [])
      .filter(function (p) { return Math.abs(p.beat - point.beat) > 1e-9; })
      .concat([point]));
    return { project: next, point: point };
  }
  function moveTempoPoint(project, pointId, beat, bpm) {
    var next = cloneProject(project);
    next.tempoMap = sortTempoMap((next.tempoMap || []).map(function (p) {
      var c = deepClone(p);
      if (c.id === pointId) {
        c.beat = Math.max(0, beat);
        c.bpm = clamp(num(bpm, c.bpm), 20, 400);
      }
      return c;
    }));
    return next;
  }
  function deleteTempoPoint(project, pointId) {
    var next = cloneProject(project);
    next.tempoMap = (next.tempoMap || []).filter(function (p) {
      return p.id !== pointId;
    });
    return next;
  }
  // 某拍的速度：step 取最近前點；linear 在兩點間內插。
  function bpmAtBeat(project, beat) {
    var map = sortTempoMap(project.tempoMap || []);
    if (!map.length) return project.bpm || 120;
    if (beat < map[0].beat) return project.bpm || 120;
    for (var i = 0; i < map.length; i++) {
      var cur = map[i], nxt = map[i + 1];
      if (!nxt) return cur.bpm;
      if (beat >= cur.beat && beat < nxt.beat) {
        if (cur.curve === 'linear') {
          var t = (beat - cur.beat) / Math.max(1e-9, nxt.beat - cur.beat);
          return lerp(cur.bpm, nxt.bpm, t);
        }
        return cur.bpm;
      }
    }
    return map[map.length - 1].bpm;
  }
  // 拍 -> 秒：分段積分（linear 段用梯形近似細分）。
  function beatToSeconds(project, beat) {
    if (beat <= 0) return 0;
    var map = sortTempoMap(project.tempoMap || []);
    var points = [{ beat: 0, bpm: bpmAtBeat(project, 0), curve: 'step' }]
      .concat(map.filter(function (p) { return p.beat > 0 && p.beat < beat; }))
      .concat([{ beat: beat, bpm: bpmAtBeat(project, beat), curve: 'step' }]);
    var seconds = 0;
    for (var i = 0; i < points.length - 1; i++) {
      var a = points[i], b = points[i + 1];
      var span = b.beat - a.beat;
      if (span <= 0) continue;
      var bpmA = bpmAtBeat(project, a.beat);
      var bpmB = bpmAtBeat(project, Math.max(a.beat, b.beat - 1e-6));
      if (epsEq(bpmA, bpmB, 1e-9)) {
        seconds += span * 60 / bpmA;
      } else {
        // 線性變速：積分 60/bpm(t) dt = 60*span/(bpmB-bpmA)*ln(bpmB/bpmA)
        seconds += 60 * span / (bpmB - bpmA) * Math.log(bpmB / bpmA);
      }
    }
    return seconds;
  }
  function secondsToBeat(project, seconds) {
    if (seconds <= 0) return 0;
    // 二分搜尋反函數（beatToSeconds 單調遞增）
    var lo = 0, hi = Math.max(16, seconds * 8);
    while (beatToSeconds(project, hi) < seconds && hi < 1e7) hi *= 2;
    for (var i = 0; i < 60; i++) {
      var mid = (lo + hi) / 2;
      if (beatToSeconds(project, mid) < seconds) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }
  function formatTime(seconds) {
    var s = Math.max(0, seconds);
    var m = Math.floor(s / 60);
    var sec = s - m * 60;
    return m + ':' + (sec < 10 ? '0' : '') + sec.toFixed(2);
  }
  function projectDurationSeconds(project) {
    return beatToSeconds(project, projectEndBeat(project));
  }
  // 漸快/漸慢：在 from..to 之間插入 linear 速度點。
  function tempoRamp(project, fromBeat, toBeat, fromBpm, toBpm) {
    var a = addTempoPoint(project, fromBeat, fromBpm, 'linear').project;
    var b = addTempoPoint(a, toBeat, toBpm, 'step').project;
    return b;
  }
  function tapTempo(tapTimesMs) {
    if (!tapTimesMs || tapTimesMs.length < 2) return null;
    var intervals = [];
    for (var i = 1; i < tapTimesMs.length; i++) {
      intervals.push(tapTimesMs[i] - tapTimesMs[i - 1]);
    }
    intervals.sort(function (a, b) { return a - b; });
    var median = intervals[Math.floor(intervals.length / 2)];
    if (median <= 0) return null;
    return clamp(Math.round(60000 / median * 10) / 10, 20, 400);
  }

  function sortTimeSigMap(map) {
    return (map || []).slice().sort(function (a, b) { return a.beat - b.beat; });
  }
  function addTimeSigPoint(project, beat, numBeats, den) {
    var next = cloneProject(project);
    var point = {
      id: nextId('timesig'),
      beat: Math.max(0, beat),
      num: clamp(Math.round(numBeats), 1, 32),
      den: [1, 2, 4, 8, 16, 32].indexOf(den) >= 0 ? den : 4
    };
    next.timeSigMap = sortTimeSigMap((next.timeSigMap || [])
      .filter(function (p) { return Math.abs(p.beat - point.beat) > 1e-9; })
      .concat([point]));
    return { project: next, point: point };
  }
  function deleteTimeSigPoint(project, pointId) {
    var next = cloneProject(project);
    next.timeSigMap = (next.timeSigMap || []).filter(function (p) {
      return p.id !== pointId;
    });
    return next;
  }
  function timeSigAtBeat(project, beat) {
    var map = sortTimeSigMap(project.timeSigMap || []);
    var current = project.timeSig || { num: 4, den: 4 };
    map.forEach(function (p) {
      if (p.beat <= beat + 1e-9) current = { num: p.num, den: p.den };
    });
    return current;
  }
  function beatsPerBarAt(project, beat) {
    var ts = timeSigAtBeat(project, beat);
    return ts.num * (4 / ts.den);
  }
  // 產生小節清單（考慮拍號變化）：[{bar, startBeat, lengthBeats, num, den}]
  function barList(project, totalBeats) {
    var end = totalBeats == null ? projectEndBeat(project) : totalBeats;
    var bars = [];
    var beat = 0, bar = 1;
    while (beat < end - 1e-9 && bars.length < 100000) {
      var ts = timeSigAtBeat(project, beat);
      var len = ts.num * (4 / ts.den);
      // 若拍號在小節中間改變，截斷本小節
      var nextChange = sortTimeSigMap(project.timeSigMap || [])
        .filter(function (p) { return p.beat > beat + 1e-9 && p.beat < beat + len; })[0];
      if (nextChange) len = nextChange.beat - beat;
      bars.push({
        bar: bar, startBeat: beat, lengthBeats: len,
        num: ts.num, den: ts.den
      });
      beat += len;
      bar++;
    }
    return bars;
  }
  function beatToBarBeat(project, beat) {
    var bars = barList(project, beat + beatsPerBarAt(project, beat));
    for (var i = bars.length - 1; i >= 0; i--) {
      if (beat >= bars[i].startBeat - 1e-9) {
        var within = beat - bars[i].startBeat;
        return {
          bar: bars[i].bar,
          beatInBar: Math.floor(within) + 1,
          tick: Math.round(mod(within, 1) * 480),
          barStartBeat: bars[i].startBeat,
          timeSig: { num: bars[i].num, den: bars[i].den }
        };
      }
    }
    return { bar: 1, beatInBar: 1, tick: 0, barStartBeat: 0, timeSig: project.timeSig };
  }
  function barBeatToBeat(project, bar, beatInBar) {
    var bars = barList(project, bar * 32);
    var target = bars.filter(function (b) { return b.bar === bar; })[0];
    if (!target) {
      var last = bars[bars.length - 1];
      var extraBars = bar - (last ? last.bar : 1);
      var base = last ? last.startBeat + last.lengthBeats : 0;
      return base + extraBars * beatsPerBar(project) + (beatInBar - 1);
    }
    return target.startBeat + (beatInBar - 1);
  }
  function formatBarBeat(project, beat) {
    var bb = beatToBarBeat(project, beat);
    return bb.bar + ':' + bb.beatInBar + ':' +
      String(bb.tick).padStart(3, '0');
  }
  // 節拍器點擊排程：回傳範圍內每拍 {beat, accent, seconds}
  function metronomeClicks(project, fromBeat, toBeat, subdivision) {
    var clicks = [];
    var sub = Math.max(1, Math.round(num(subdivision, 1)));
    var bars = barList(project, toBeat);
    bars.forEach(function (bar) {
      var beatsInBar = Math.round(bar.lengthBeats);
      for (var b = 0; b < beatsInBar; b++) {
        for (var s = 0; s < sub; s++) {
          var beat = bar.startBeat + b + s / sub;
          if (beat < fromBeat || beat >= toBeat) continue;
          clicks.push({
            beat: beat,
            bar: bar.bar,
            beatInBar: b + 1,
            accent: b === 0 && s === 0 ? 'downbeat'
              : (s === 0 ? 'beat' : 'sub'),
            seconds: beatToSeconds(project, beat)
          });
        }
      }
    });
    return clicks;
  }
  // 倒數預備拍（count-in）資訊。
  function countIn(project, startBeat, bars) {
    var bpb = beatsPerBarAt(project, startBeat);
    var countBars = Math.max(1, Math.round(num(bars, 1)));
    var from = startBeat - bpb * countBars;
    return {
      fromBeat: from,
      toBeat: startBeat,
      clicks: metronomeClicks(project, Math.max(0, from), startBeat, 1)
        .map(function (c) {
          c.offsetSeconds = beatToSeconds(project, c.beat) -
            beatToSeconds(project, Math.max(0, from));
          return c;
        })
    };
  }

  // ---------- 迴圈區域 / Punch 錄音 ----------
  function setLoop(project, start, end, enabled) {
    var next = cloneProject(project);
    next.loop = {
      start: Math.max(0, Math.min(start, end)),
      end: Math.max(start, end),
      enabled: enabled == null ? true : !!enabled
    };
    if (next.loop.end - next.loop.start < 0.01) next.loop.end = next.loop.start + 0.01;
    return next;
  }
  function loopLength(loop) { return Math.max(0, loop.end - loop.start); }
  function moveLoop(project, delta) {
    var loop = project.loop || { start: 0, end: 16, enabled: false };
    var len = loopLength(loop);
    var start = Math.max(0, loop.start + delta);
    return setLoop(project, start, start + len, loop.enabled);
  }
  function resizeLoop(project, edge, delta) {
    var loop = project.loop || { start: 0, end: 16, enabled: false };
    if (edge === 'left') {
      return setLoop(project, Math.max(0, loop.start + delta), loop.end, loop.enabled);
    }
    return setLoop(project, loop.start, loop.end + delta, loop.enabled);
  }
  function doubleLoop(project) {
    var loop = project.loop;
    return setLoop(project, loop.start, loop.start + loopLength(loop) * 2, loop.enabled);
  }
  function halveLoop(project) {
    var loop = project.loop;
    return setLoop(project, loop.start, loop.start + loopLength(loop) / 2, loop.enabled);
  }
  function loopToSection(project, sectionId) {
    var section = (project.sections || []).filter(function (s) {
      return s.id === sectionId;
    })[0];
    if (!section) return project;
    return setLoop(project, section.startBeat,
      section.startBeat + section.lengthBeats, true);
  }
  function loopToSelection(project, region) {
    return setLoop(project, region.startBeat, region.endBeat, true);
  }
  function toggleLoop(project) {
    var next = cloneProject(project);
    next.loop = Object.assign({}, next.loop, { enabled: !next.loop.enabled });
    return next;
  }
  // 播放頭推進：處理 loop 繞回，回傳 {beat, looped, loopCount}
  function advancePlayhead(project, beat, deltaBeats) {
    var loop = project.loop || {};
    var next = beat + deltaBeats;
    var looped = 0;
    if (loop.enabled && loopLength(loop) > 0 && next >= loop.end) {
      var over = next - loop.start;
      looped = Math.floor(over / loopLength(loop));
      next = loop.start + mod(over, loopLength(loop));
    }
    return { beat: Math.max(0, next), looped: looped };
  }
  function setPunch(project, start, end, enabled) {
    var next = cloneProject(project);
    next.punch = {
      start: Math.max(0, Math.min(start, end)),
      end: Math.max(start, end),
      enabled: enabled == null ? true : !!enabled
    };
    return next;
  }
  function isInPunch(project, beat) {
    var punch = project.punch || {};
    return !!punch.enabled && beat >= punch.start && beat < punch.end;
  }
  // Punch 錄音結果合併：新錄 clip 只保留 punch 範圍，舊 clip 區外保留。
  function applyPunchRecording(project, trackId, recordedClip) {
    var punch = project.punch || {};
    if (!punch.enabled) {
      return addClipToProject(project, trackId, recordedClip, 'overlap-trim');
    }
    var region = makeRegion(punch.start, punch.end, [trackId]);
    var cleared = deleteRegion(project, region).project;
    var trimmed = cloneClip(recordedClip);
    if (trimmed.startBeat < punch.start) {
      trimmed = trimClip(trimmed, 'left', punch.start - trimmed.startBeat);
    }
    if (clipEnd(trimmed) > punch.end) {
      trimmed = trimClip(trimmed, 'right', punch.end - clipEnd(trimmed));
    }
    return addClipToProject(cleared, trackId, trimmed, 'overlap-trim');
  }

  // ---------- Take Lanes / Comping ----------
  function addTake(track, take) {
    var next = cloneTrack(track);
    var entry = {
      id: take.id || nextId('take'),
      name: take.name || ('Take ' + ((next.takes || []).length + 1)),
      clip: cloneClip(take.clip),
      recordedAt: take.recordedAt || Date.now(),
      rating: clamp(Math.round(num(take.rating, 0)), 0, 5),
      color: take.color || CLIP_COLORS[(next.takes || []).length % CLIP_COLORS.length]
    };
    next.takes = (next.takes || []).concat([entry]);
    return { track: next, take: entry };
  }
  function removeTake(track, takeId) {
    var next = cloneTrack(track);
    next.takes = (next.takes || []).filter(function (t) { return t.id !== takeId; });
    next.compRegions = (next.compRegions || []).filter(function (r) {
      return r.takeId !== takeId;
    });
    return next;
  }
  function rateTake(track, takeId, rating) {
    var next = cloneTrack(track);
    next.takes = (next.takes || []).map(function (t) {
      var c = deepClone(t);
      if (c.id === takeId) c.rating = clamp(Math.round(rating), 0, 5);
      return c;
    });
    return next;
  }
  // Comp 區域：指定某時間段使用某 take。重疊時新區域覆蓋舊的（切分）。
  function setCompRegion(track, takeId, startBeat, endBeat) {
    var next = cloneTrack(track);
    var region = {
      id: nextId('comp'), takeId: takeId,
      startBeat: Math.min(startBeat, endBeat),
      endBeat: Math.max(startBeat, endBeat)
    };
    var kept = [];
    (next.compRegions || []).forEach(function (r) {
      if (!rangesOverlap(r.startBeat, r.endBeat, region.startBeat, region.endBeat)) {
        kept.push(r);
        return;
      }
      if (r.startBeat < region.startBeat) {
        kept.push(Object.assign({}, r, { endBeat: region.startBeat }));
      }
      if (r.endBeat > region.endBeat) {
        kept.push(Object.assign({}, r, {
          id: nextId('comp'), startBeat: region.endBeat
        }));
      }
    });
    next.compRegions = kept.concat([region])
      .sort(function (a, b) { return a.startBeat - b.startBeat; });
    return { track: next, region: region };
  }
  function clearCompRegions(track, startBeat, endBeat) {
    var next = cloneTrack(track);
    if (startBeat == null) {
      next.compRegions = [];
      return next;
    }
    var kept = [];
    (next.compRegions || []).forEach(function (r) {
      if (!rangesOverlap(r.startBeat, r.endBeat, startBeat, endBeat)) {
        kept.push(r);
        return;
      }
      if (r.startBeat < startBeat) {
        kept.push(Object.assign({}, r, { endBeat: startBeat }));
      }
      if (r.endBeat > endBeat) {
        kept.push(Object.assign({}, r, { id: nextId('comp'), startBeat: endBeat }));
      }
    });
    next.compRegions = kept;
    return next;
  }
  function compRegionAt(track, beat) {
    return (track.compRegions || []).filter(function (r) {
      return beat >= r.startBeat && beat < r.endBeat;
    })[0] || null;
  }
  // 把 comp 結果攤平成 clips（每個 comp 區域一段，內容取自對應 take）。
  function flattenComp(track) {
    var takesById = {};
    (track.takes || []).forEach(function (t) { takesById[t.id] = t; });
    var clips = [];
    (track.compRegions || []).forEach(function (region) {
      var take = takesById[region.takeId];
      if (!take) return;
      var clip = cloneClip(take.clip);
      clip.id = nextId('clip');
      clip.name = take.name + '（comp）';
      if (clip.startBeat < region.startBeat) {
        clip = trimClip(clip, 'left', region.startBeat - clip.startBeat);
      }
      if (clipEnd(clip) > region.endBeat) {
        clip = trimClip(clip, 'right', region.endBeat - clipEnd(clip));
      }
      clip.sourceTakeId = take.id;
      clips.push(clip);
    });
    return sortClips(clips);
  }
  function applyCompToTrack(track) {
    var next = cloneTrack(track);
    next.clips = flattenComp(track);
    return next;
  }
  // 循環錄音：loop 內錄了 N 圈，依圈切成 takes。
  function cycleRecordTakes(track, recordedClip, loop) {
    var len = loopLength(loop);
    if (len <= 0) return { track: cloneTrack(track), takes: [] };
    var total = clipDuration(recordedClip);
    var cycles = Math.max(1, Math.floor(total / len));
    var current = cloneTrack(track);
    var takes = [];
    for (var i = 0; i < cycles; i++) {
      var clip = cloneClip(recordedClip);
      clip.id = nextId('clip');
      clip.startBeat = loop.start;
      clip.lengthBeats = len;
      clip.loopCount = 1;
      clip.offsetBeats = i * len;
      clip.notes = (recordedClip.notes || []).filter(function (n) {
        return n.start >= i * len && n.start < (i + 1) * len;
      }).map(function (n) {
        var c = deepClone(n);
        c.id = nextId('n');
        c.start = n.start - i * len;
        return c;
      });
      var added = addTake(current, {
        name: '循環 Take ' + (i + 1), clip: clip
      });
      current = added.track;
      takes.push(added.take);
    }
    return { track: current, takes: takes };
  }
  function bestTake(track) {
    var takes = (track.takes || []).slice()
      .sort(function (a, b) { return b.rating - a.rating; });
    return takes[0] || null;
  }

  // ---------- Freeze / Bounce 描述 ----------
  // 產生 freeze 描述子（實際渲染由音訊層執行；此處計算範圍與音符事件）。
  function freezeTrackDescriptor(project, trackId, opts) {
    opts = opts || {};
    var track = findTrack(project, trackId);
    if (!track) return null;
    var start = num(opts.startBeat, 0);
    var end = num(opts.endBeat, projectEndBeat(project));
    var events = [];
    (track.clips || []).forEach(function (clip) {
      if (clip.muted) return;
      var loops = Math.max(1, clip.loopCount || 1);
      for (var l = 0; l < loops; l++) {
        var offset = clip.startBeat + l * clip.lengthBeats;
        (clip.notes || []).forEach(function (n) {
          var absStart = offset + n.start;
          if (absStart < start || absStart >= end) return;
          events.push({
            pitch: clamp(n.pitch + (clip.transpose || 0), 0, 127),
            startBeat: absStart,
            endBeat: absStart + n.length,
            startSeconds: beatToSeconds(project, absStart),
            endSeconds: beatToSeconds(project, absStart + n.length),
            velocity: n.velocity,
            gain: clipGainAt(clip, absStart)
          });
        });
      }
    });
    events.sort(function (a, b) { return a.startBeat - b.startBeat; });
    return {
      kind: 'freeze',
      trackId: trackId, trackName: track.name,
      instrument: track.instrument,
      effects: deepClone(track.effects || []),
      startBeat: start, endBeat: end,
      durationSeconds: beatToSeconds(project, end) - beatToSeconds(project, start),
      sampleRate: project.sampleRate || 48000,
      noteEvents: events,
      label: '凍結軌道「' + track.name + '」'
    };
  }
  function bounceDescriptor(project, opts) {
    opts = opts || {};
    var start = num(opts.startBeat, 0);
    var end = num(opts.endBeat, projectEndBeat(project));
    var trackIds = opts.trackIds ||
      (project.tracks || []).map(function (t) { return t.id; });
    return {
      kind: 'bounce',
      format: opts.format || 'wav',
      bitDepth: opts.bitDepth || 24,
      sampleRate: opts.sampleRate || project.sampleRate || 48000,
      normalize: !!opts.normalize,
      startBeat: start, endBeat: end,
      durationSeconds: beatToSeconds(project, end) - beatToSeconds(project, start),
      tracks: trackIds.map(function (id) {
        return freezeTrackDescriptor(project, id, { startBeat: start, endBeat: end });
      }).filter(Boolean),
      includeTailSeconds: num(opts.tailSeconds, 2),
      label: '匯出混音（' + (opts.format || 'wav').toUpperCase() + '）'
    };
  }
  function setTrackFrozen(project, trackId, frozen) {
    var next = cloneProject(project);
    var track = findTrack(next, trackId);
    if (track) track.frozen = !!frozen;
    return next;
  }

  // ---------- 資料夾 / 群組軌 ----------
  function createFolder(project, name, childIds) {
    var next = cloneProject(project);
    var folder = makeTrack({ name: name || '資料夾', type: 'folder' });
    var firstChildIdx = next.tracks.findIndex(function (t) {
      return (childIds || []).indexOf(t.id) >= 0;
    });
    (childIds || []).forEach(function (id) {
      var child = findTrack(next, id);
      if (child) child.folderId = folder.id;
    });
    if (firstChildIdx >= 0) next.tracks.splice(firstChildIdx, 0, folder);
    else next.tracks.push(folder);
    return { project: next, folder: folder };
  }
  function addToFolder(project, folderId, trackId) {
    var next = cloneProject(project);
    var track = findTrack(next, trackId);
    if (track && track.type !== 'folder') track.folderId = folderId;
    return next;
  }
  function removeFromFolder(project, trackId) {
    var next = cloneProject(project);
    var track = findTrack(next, trackId);
    if (track) track.folderId = null;
    return next;
  }
  function folderChildren(project, folderId) {
    return (project.tracks || []).filter(function (t) {
      return t.folderId === folderId;
    });
  }
  // 可見軌道清單（資料夾收合時隱藏子軌），含縮排層級。
  function visibleTracks(project) {
    var collapsedFolders = {};
    (project.tracks || []).forEach(function (t) {
      if (t.type === 'folder' && t.collapsed) collapsedFolders[t.id] = true;
    });
    return (project.tracks || [])
      .filter(function (t) { return !t.folderId || !collapsedFolders[t.folderId]; })
      .map(function (t) {
        return { track: t, depth: t.folderId ? 1 : 0 };
      });
  }
  function toggleFolder(project, folderId) {
    var next = cloneProject(project);
    var folder = findTrack(next, folderId);
    if (folder) folder.collapsed = !folder.collapsed;
    return next;
  }
  // 有效混音狀態：考慮 solo/mute 與資料夾繼承。
  function effectiveTrackState(project, trackId) {
    var track = findTrack(project, trackId);
    if (!track) return null;
    var anySolo = (project.tracks || []).some(function (t) { return t.solo; });
    var folder = track.folderId ? findTrack(project, track.folderId) : null;
    var muted = track.mute || (folder && folder.mute) ||
      (anySolo && !track.solo && !(folder && folder.solo));
    return {
      audible: !muted,
      volume: track.volume * (folder ? folder.volume : 1),
      pan: clamp(track.pan + (folder ? folder.pan : 0), -1, 1),
      mutedByFolder: !!(folder && folder.mute),
      soloedOut: anySolo && !track.solo
    };
  }
  function moveTrack(project, trackId, toIndex) {
    var next = cloneProject(project);
    var idx = next.tracks.findIndex(function (t) { return t.id === trackId; });
    if (idx < 0) return next;
    var track = next.tracks.splice(idx, 1)[0];
    var dest = clamp(toIndex, 0, next.tracks.length);
    next.tracks.splice(dest, 0, track);
    return next;
  }
  function addTrack(project, opts, atIndex) {
    var next = cloneProject(project);
    var track = makeTrack(opts || {});
    if (atIndex == null) next.tracks.push(track);
    else next.tracks.splice(clamp(atIndex, 0, next.tracks.length), 0, track);
    return { project: next, track: track };
  }
  function deleteTrack(project, trackId) {
    var next = cloneProject(project);
    next.tracks = next.tracks.filter(function (t) { return t.id !== trackId; });
    next.tracks.forEach(function (t) {
      if (t.folderId === trackId) t.folderId = null;
    });
    return next;
  }
  function duplicateTrack(project, trackId, includeClips) {
    var next = cloneProject(project);
    var idx = next.tracks.findIndex(function (t) { return t.id === trackId; });
    if (idx < 0) return { project: project, track: null };
    var copy = cloneTrack(next.tracks[idx]);
    copy.id = nextId('track');
    copy.name = copy.name + ' 複本';
    if (includeClips === false) copy.clips = [];
    else copy.clips = copy.clips.map(function (c) {
      var cc = cloneClip(c);
      cc.id = nextId('clip');
      return cc;
    });
    next.tracks.splice(idx + 1, 0, copy);
    return { project: next, track: copy };
  }

  // ---------- 自動化通道 ----------
  var AUTOMATION_PARAMS = [
    { id: 'volume', label: '音量', min: 0, max: 1.5, defaultValue: 0.8, unit: '' },
    { id: 'pan', label: '聲像', min: -1, max: 1, defaultValue: 0, unit: '' },
    { id: 'filterCutoff', label: '濾波截止', min: 20, max: 20000, defaultValue: 20000, unit: 'Hz', log: true },
    { id: 'resonance', label: '共振', min: 0, max: 1, defaultValue: 0.1, unit: '' },
    { id: 'reverbMix', label: '殘響混合', min: 0, max: 1, defaultValue: 0.2, unit: '' },
    { id: 'delayMix', label: '延遲混合', min: 0, max: 1, defaultValue: 0, unit: '' },
    { id: 'pitchBend', label: '滑音', min: -12, max: 12, defaultValue: 0, unit: '半音' },
    { id: 'modWheel', label: '調變輪', min: 0, max: 127, defaultValue: 0, unit: '' },
    { id: 'expression', label: '表情', min: 0, max: 127, defaultValue: 127, unit: '' },
    { id: 'sustain', label: '延音踏板', min: 0, max: 1, defaultValue: 0, unit: '', stepped: true }
  ];
  function automationParamList() {
    return AUTOMATION_PARAMS.map(function (p) { return Object.assign({}, p); });
  }
  function automationParam(paramId) {
    return AUTOMATION_PARAMS.filter(function (p) { return p.id === paramId; })[0] ||
      { id: paramId, label: paramId, min: 0, max: 1, defaultValue: 0, unit: '' };
  }
  function sortAutomationPoints(points) {
    return (points || []).slice().sort(function (a, b) { return a.beat - b.beat; });
  }
  function getAutomationLane(track, paramId) {
    var lane = (track.automation || {})[paramId];
    return lane ? deepClone(lane) : { paramId: paramId, points: [], enabled: true };
  }
  function setAutomationLane(track, paramId, lane) {
    var next = cloneTrack(track);
    next.automation = next.automation || {};
    next.automation[paramId] = {
      paramId: paramId,
      points: sortAutomationPoints(lane.points || []),
      enabled: lane.enabled !== false
    };
    return next;
  }
  function addAutomationPoint(track, paramId, beat, value, curve) {
    var param = automationParam(paramId);
    var lane = getAutomationLane(track, paramId);
    var point = {
      id: nextId('auto'),
      beat: Math.max(0, beat),
      value: clamp(num(value, param.defaultValue), param.min, param.max),
      curve: curve || (param.stepped ? 'step' : 'linear')
    };
    lane.points = sortAutomationPoints(lane.points
      .filter(function (p) { return Math.abs(p.beat - point.beat) > 1e-9; })
      .concat([point]));
    return { track: setAutomationLane(track, paramId, lane), point: point };
  }
  function moveAutomationPoint(track, paramId, pointId, beat, value) {
    var param = automationParam(paramId);
    var lane = getAutomationLane(track, paramId);
    lane.points = sortAutomationPoints(lane.points.map(function (p) {
      if (p.id !== pointId) return p;
      return {
        id: p.id,
        beat: Math.max(0, beat),
        value: clamp(num(value, p.value), param.min, param.max),
        curve: p.curve
      };
    }));
    return setAutomationLane(track, paramId, lane);
  }
  function deleteAutomationPoint(track, paramId, pointId) {
    var lane = getAutomationLane(track, paramId);
    lane.points = lane.points.filter(function (p) { return p.id !== pointId; });
    return setAutomationLane(track, paramId, lane);
  }
  function clearAutomation(track, paramId) {
    var next = cloneTrack(track);
    if (next.automation) delete next.automation[paramId];
    return next;
  }
  // 曲線段取樣：t 0..1 的插值形狀。
  function automationCurveT(t, curve) {
    t = clamp(t, 0, 1);
    switch (curve) {
      case 'step': return 0;
      case 'exp': return t * t;
      case 'log': return Math.sqrt(t);
      case 'sine': return 0.5 - 0.5 * Math.cos(Math.PI * t);
      case 'sCurve': return t * t * (3 - 2 * t);
      case 'hold': return t < 1 ? 0 : 1;
      default: return t;
    }
  }
  function automationValueAt(track, paramId, beat) {
    var param = automationParam(paramId);
    var lane = (track.automation || {})[paramId];
    if (!lane || lane.enabled === false || !lane.points || !lane.points.length) {
      return paramId === 'volume' ? track.volume
        : (paramId === 'pan' ? track.pan : param.defaultValue);
    }
    var pts = sortAutomationPoints(lane.points);
    if (beat <= pts[0].beat) return pts[0].value;
    if (beat >= pts[pts.length - 1].beat) return pts[pts.length - 1].value;
    for (var i = 0; i < pts.length - 1; i++) {
      var a = pts[i], b = pts[i + 1];
      if (beat >= a.beat && beat <= b.beat) {
        var t = (beat - a.beat) / Math.max(1e-9, b.beat - a.beat);
        t = automationCurveT(t, a.curve);
        if (param.log) {
          return Math.exp(lerp(Math.log(a.value), Math.log(b.value), t));
        }
        return lerp(a.value, b.value, t);
      }
    }
    return param.defaultValue;
  }
  function sampleAutomation(track, paramId, fromBeat, toBeat, samples) {
    var count = Math.max(2, Math.round(num(samples, 128)));
    var out = [];
    for (var i = 0; i < count; i++) {
      var beat = lerp(fromBeat, toBeat, i / (count - 1));
      out.push({ beat: beat, value: automationValueAt(track, paramId, beat) });
    }
    return out;
  }
  // 通道幾何：value <-> y（log 參數用對數刻度）。
  function automationValueToY(paramId, value, laneHeight) {
    var param = automationParam(paramId);
    var t;
    if (param.log) {
      t = (Math.log(clamp(value, param.min, param.max)) - Math.log(param.min)) /
        (Math.log(param.max) - Math.log(param.min));
    } else {
      t = (clamp(value, param.min, param.max) - param.min) / (param.max - param.min);
    }
    return laneHeight * (1 - t);
  }
  function automationYToValue(paramId, y, laneHeight) {
    var param = automationParam(paramId);
    var t = clamp(1 - y / laneHeight, 0, 1);
    if (param.log) {
      return Math.exp(lerp(Math.log(param.min), Math.log(param.max), t));
    }
    return lerp(param.min, param.max, t);
  }
  // 自動化點命中測試（像素座標，view 提供 beat<->x）。
  function hitTestAutomationPoint(view, track, paramId, x, y, laneHeight, tolerancePx) {
    var tol = tolerancePx == null ? 8 : tolerancePx;
    var lane = getAutomationLane(track, paramId);
    var best = null, bestDist = Infinity;
    lane.points.forEach(function (p) {
      var px = (p.beat - view.scrollBeat) * view.pxPerBeat;
      var py = automationValueToY(paramId, p.value, laneHeight);
      var dist = Math.hypot(px - x, py - y);
      if (dist < bestDist && dist <= tol) { bestDist = dist; best = p; }
    });
    return best;
  }
  // 區段拖曳：把 [start,end] 內自動化點整體加 delta（value 方向）。
  function dragAutomationRange(track, paramId, startBeat, endBeat, deltaValue) {
    var param = automationParam(paramId);
    var lane = getAutomationLane(track, paramId);
    lane.points = lane.points.map(function (p) {
      if (p.beat < startBeat || p.beat > endBeat) return p;
      return Object.assign({}, p, {
        value: clamp(p.value + deltaValue, param.min, param.max)
      });
    });
    return setAutomationLane(track, paramId, lane);
  }
  // 產生 LFO 形狀自動化（正弦/三角/方波/鋸齒）。
  function generateLfoAutomation(track, paramId, opts) {
    opts = opts || {};
    var param = automationParam(paramId);
    var from = num(opts.startBeat, 0);
    var to = num(opts.endBeat, from + 16);
    var period = Math.max(0.05, num(opts.periodBeats, 1));
    var depth = clamp(num(opts.depth, 0.5), 0, 1);
    var center = num(opts.center, (param.min + param.max) / 2);
    var shape = opts.shape || 'sine';
    var pointsPerCycle = Math.max(2, Math.round(num(opts.pointsPerCycle, 8)));
    var lane = getAutomationLane(track, paramId);
    lane.points = lane.points.filter(function (p) {
      return p.beat < from || p.beat > to;
    });
    var amp = (param.max - param.min) / 2 * depth;
    function shapeValue(phase) {
      switch (shape) {
        case 'triangle': return phase < 0.5 ? phase * 4 - 1 : 3 - phase * 4;
        case 'square': return phase < 0.5 ? 1 : -1;
        case 'saw': return phase * 2 - 1;
        case 'sawDown': return 1 - phase * 2;
        default: return Math.sin(phase * Math.PI * 2);
      }
    }
    var step = period / pointsPerCycle;
    for (var beat = from; beat <= to + 1e-9; beat += step) {
      var phase = mod((beat - from) / period, 1);
      lane.points.push({
        id: nextId('auto'),
        beat: Math.round(beat * 1e6) / 1e6,
        value: clamp(center + shapeValue(phase) * amp, param.min, param.max),
        curve: shape === 'square' ? 'step' : 'linear'
      });
    }
    lane.points = sortAutomationPoints(lane.points);
    return setAutomationLane(track, paramId, lane);
  }
  // 斜坡自動化（淡入淡出式）。
  function automationRamp(track, paramId, fromBeat, toBeat, fromValue, toValue, curve) {
    var param = automationParam(paramId);
    var lane = getAutomationLane(track, paramId);
    lane.points = lane.points.filter(function (p) {
      return p.beat < fromBeat || p.beat > toBeat;
    }).concat([
      { id: nextId('auto'), beat: fromBeat, value: clamp(fromValue, param.min, param.max), curve: curve || 'linear' },
      { id: nextId('auto'), beat: toBeat, value: clamp(toValue, param.min, param.max), curve: 'linear' }
    ]);
    lane.points = sortAutomationPoints(lane.points);
    return setAutomationLane(track, paramId, lane);
  }
  // 簡化自動化點（Ramer-Douglas-Peucker，容差以正規化值計）。
  function simplifyAutomation(track, paramId, tolerance) {
    var param = automationParam(paramId);
    var lane = getAutomationLane(track, paramId);
    var pts = sortAutomationPoints(lane.points);
    if (pts.length <= 2) return cloneTrack(track);
    var tol = num(tolerance, 0.02) * (param.max - param.min);
    function rdp(list) {
      if (list.length <= 2) return list;
      var first = list[0], last = list[list.length - 1];
      var maxDist = 0, maxIdx = -1;
      for (var i = 1; i < list.length - 1; i++) {
        var t = (list[i].beat - first.beat) /
          Math.max(1e-9, last.beat - first.beat);
        var expected = lerp(first.value, last.value, t);
        var dist = Math.abs(list[i].value - expected);
        if (dist > maxDist) { maxDist = dist; maxIdx = i; }
      }
      if (maxDist <= tol) return [first, last];
      var left = rdp(list.slice(0, maxIdx + 1));
      var right = rdp(list.slice(maxIdx));
      return left.slice(0, -1).concat(right);
    }
    lane.points = rdp(pts);
    return setAutomationLane(track, paramId, lane);
  }
  // 把自動化縮放/偏移（整體調整）。
  function scaleAutomation(track, paramId, factor, offset) {
    var param = automationParam(paramId);
    var lane = getAutomationLane(track, paramId);
    lane.points = lane.points.map(function (p) {
      return Object.assign({}, p, {
        value: clamp(p.value * factor + num(offset, 0), param.min, param.max)
      });
    });
    return setAutomationLane(track, paramId, lane);
  }
  function copyAutomation(track, fromParam, toParam) {
    var lane = getAutomationLane(track, fromParam);
    var mapped = {
      paramId: toParam, enabled: true,
      points: lane.points.map(function (p) {
        return { id: nextId('auto'), beat: p.beat, value: p.value, curve: p.curve };
      })
    };
    return setAutomationLane(track, toParam, mapped);
  }

  // ---------- 時間軸檢視幾何 ----------
  function createView(opts) {
    opts = opts || {};
    return {
      pxPerBeat: clamp(num(opts.pxPerBeat, 24), 1, 480),
      scrollBeat: Math.max(0, num(opts.scrollBeat, 0)),
      width: num(opts.width, 1200),
      trackHeaderWidth: num(opts.trackHeaderWidth, 180),
      rulerHeight: num(opts.rulerHeight, 28),
      snapEnabled: opts.snapEnabled !== false,
      gridBeats: num(opts.gridBeats, 1)
    };
  }
  function beatToX(view, beat) { return (beat - view.scrollBeat) * view.pxPerBeat; }
  function xToBeat(view, x) { return view.scrollBeat + x / view.pxPerBeat; }
  function visibleBeatRange(view) {
    return { start: view.scrollBeat, end: view.scrollBeat + view.width / view.pxPerBeat };
  }
  function zoomAt(view, anchorX, factor) {
    var anchorBeat = xToBeat(view, anchorX);
    view.pxPerBeat = clamp(view.pxPerBeat * factor, 1, 480);
    view.scrollBeat = Math.max(0, anchorBeat - anchorX / view.pxPerBeat);
    return view;
  }
  function scrollBy(view, dBeat) {
    view.scrollBeat = Math.max(0, view.scrollBeat + dBeat);
    return view;
  }
  // 播放時跟隨播放頭：超出右緣（或頁式跳轉）。
  function followPlayhead(view, playheadBeat, mode) {
    var range = visibleBeatRange(view);
    if (playheadBeat < range.start || playheadBeat > range.end) {
      if (mode === 'page') {
        view.scrollBeat = Math.max(0, Math.floor(playheadBeat /
          Math.max(1, range.end - range.start)) * (range.end - range.start));
      } else {
        view.scrollBeat = Math.max(0, playheadBeat - (range.end - range.start) * 0.1);
      }
    } else if (mode === 'continuous') {
      var span = range.end - range.start;
      view.scrollBeat = Math.max(0, playheadBeat - span * 0.25);
    }
    return view;
  }
  function snapBeatToGrid(view, beat, project) {
    if (!view.snapEnabled) return Math.max(0, beat);
    var grid = view.gridBeats;
    if (grid <= 0) return Math.max(0, beat);
    return Math.max(0, Math.round(beat / grid) * grid);
  }
  // 標尺刻度：依縮放選細分層級，回傳 [{beat,x,label,kind}]
  function rulerTicks(view, project) {
    var range = visibleBeatRange(view);
    var bpb = project ? beatsPerBar(project) : 4;
    var ppb = view.pxPerBeat;
    var step;
    if (ppb < 3) step = bpb * 8;
    else if (ppb < 6) step = bpb * 4;
    else if (ppb < 12) step = bpb * 2;
    else if (ppb < 24) step = bpb;
    else if (ppb < 48) step = 1;
    else if (ppb < 96) step = 0.5;
    else if (ppb < 192) step = 0.25;
    else step = 0.125;
    var ticks = [];
    var first = Math.floor(range.start / step) * step;
    for (var beat = first; beat <= range.end + 1e-9; beat += step) {
      if (beat < 0) continue;
      var isBar = epsEq(mod(beat, bpb), 0, 1e-6);
      var isBeat = epsEq(mod(beat, 1), 0, 1e-6);
      var bar = Math.floor(beat / bpb) + 1;
      var beatInBar = Math.floor(mod(beat, bpb)) + 1;
      ticks.push({
        beat: Math.round(beat * 1e6) / 1e6,
        x: beatToX(view, beat),
        kind: isBar ? 'bar' : (isBeat ? 'beat' : 'sub'),
        bar: bar,
        beatInBar: beatInBar,
        label: isBar ? String(bar)
          : (isBeat && ppb >= 48 ? bar + '.' + beatInBar : ''),
        timeLabel: project ? formatTime(beatToSeconds(project, beat)) : ''
      });
      if (ticks.length > 4000) break;
    }
    return ticks;
  }
  // 軌道列幾何：依可見軌與高度計算 y 位置。
  function trackRows(project, opts) {
    opts = opts || {};
    var defaultHeight = num(opts.defaultHeight, 64);
    var rows = [];
    var y = 0;
    visibleTracks(project).forEach(function (entry) {
      var h = entry.track.collapsed && entry.track.type !== 'folder'
        ? 24 : num(entry.track.height, defaultHeight);
      rows.push({
        trackId: entry.track.id, track: entry.track,
        y: y, height: h, depth: entry.depth
      });
      y += h;
    });
    return { rows: rows, totalHeight: y };
  }
  function trackAtY(project, y, opts) {
    var layout = trackRows(project, opts);
    for (var i = 0; i < layout.rows.length; i++) {
      var row = layout.rows[i];
      if (y >= row.y && y < row.y + row.height) return row;
    }
    return null;
  }
  function clipRect(view, row, clip) {
    return {
      x: beatToX(view, clip.startBeat),
      y: row.y + 2,
      w: Math.max(4, clipDuration(clip) * view.pxPerBeat),
      h: row.height - 4
    };
  }
  // clip 命中：回傳 {trackId, clip, zone: body|left|right|loop}
  function hitTestClip(view, project, x, y, opts) {
    var row = trackAtY(project, y, opts);
    if (!row) return null;
    var beat = xToBeat(view, x);
    var edgeBeats = 6 / view.pxPerBeat;
    var hits = (row.track.clips || []).filter(function (clip) {
      return beat >= clip.startBeat && beat <= clipEnd(clip);
    });
    if (!hits.length) return { trackId: row.trackId, clip: null, beat: beat, row: row };
    var clip = hits[hits.length - 1];
    var zone = 'body';
    if (beat - clip.startBeat <= edgeBeats) zone = 'left';
    else if (clipEnd(clip) - beat <= edgeBeats) zone = 'right';
    else if ((clip.loopCount || 1) > 1) {
      var rel = mod(beat - clip.startBeat, clip.lengthBeats);
      if (rel <= edgeBeats) zone = 'loop';
    }
    return { trackId: row.trackId, clip: clip, zone: zone, beat: beat, row: row };
  }
  // 播放頭 / seek 數學。
  function seekBeat(view, x, project) {
    return snapBeatToGrid(view, xToBeat(view, x), project);
  }
  function nudgePlayhead(project, beat, deltaBeats) {
    return clamp(beat + deltaBeats, 0, Math.max(beat, projectEndBeat(project)));
  }
  function playheadInfo(project, beat) {
    var bb = beatToBarBeat(project, beat);
    var section = sectionAt(project, beat);
    var marker = markerAt(project, beat);
    return {
      beat: beat,
      bar: bb.bar, beatInBar: bb.beatInBar, tick: bb.tick,
      barBeatLabel: formatBarBeat(project, beat),
      seconds: beatToSeconds(project, beat),
      timeLabel: formatTime(beatToSeconds(project, beat)),
      bpm: bpmAtBeat(project, beat),
      timeSig: timeSigAtBeat(project, beat),
      sectionName: section ? section.name : null,
      markerName: marker ? marker.name : null,
      inLoop: !!(project.loop && project.loop.enabled &&
        beat >= project.loop.start && beat < project.loop.end)
    };
  }
  // 縮放至符合：專案 / 區域 / loop / 選取 clips。
  function zoomToFit(view, project, target) {
    var start = 0, end = projectEndBeat(project);
    if (target === 'loop' && project.loop) {
      start = project.loop.start;
      end = project.loop.end;
    } else if (target && typeof target === 'object') {
      start = num(target.startBeat, 0);
      end = num(target.endBeat, end);
    }
    var span = Math.max(1, end - start);
    view.pxPerBeat = clamp(view.width / span, 1, 480);
    view.scrollBeat = Math.max(0, start);
    return view;
  }
  function zoomToClips(view, project, clipIds) {
    var clips = (clipIds || []).map(function (id) {
      var f = findClip(project, id);
      return f ? f.clip : null;
    }).filter(Boolean);
    if (!clips.length) return view;
    var start = Math.min.apply(null, clips.map(function (c) { return c.startBeat; }));
    var end = Math.max.apply(null, clips.map(clipEnd));
    return zoomToFit(view, project, { startBeat: start, endBeat: end });
  }
  function zoomPreset(view, project, preset) {
    var bpb = beatsPerBar(project);
    var barsVisible = { '4bars': 4, '8bars': 8, '16bars': 16, '32bars': 32 }[preset];
    if (barsVisible) {
      view.pxPerBeat = clamp(view.width / (barsVisible * bpb), 1, 480);
    } else if (preset === 'all') {
      zoomToFit(view, project, 'project');
    }
    return view;
  }
  // Minimap 概覽：每軌 clip 密度桶 + 音符峰值。
  function minimapData(project, buckets) {
    var total = Math.max(1, projectEndBeat(project));
    var count = Math.max(8, Math.round(num(buckets, 128)));
    var bucketBeats = total / count;
    var tracks = (project.tracks || []).map(function (track) {
      var density = new Array(count).fill(0);
      var noteDensity = new Array(count).fill(0);
      (track.clips || []).forEach(function (clip) {
        var s = Math.floor(clip.startBeat / bucketBeats);
        var e = Math.min(count - 1, Math.floor((clipEnd(clip) - 1e-9) / bucketBeats));
        for (var i = Math.max(0, s); i <= e; i++) density[i] = 1;
        var loops = Math.max(1, clip.loopCount || 1);
        for (var l = 0; l < loops; l++) {
          (clip.notes || []).forEach(function (n) {
            var idx = Math.floor((clip.startBeat + l * clip.lengthBeats + n.start) /
              bucketBeats);
            if (idx >= 0 && idx < count) noteDensity[idx]++;
          });
        }
      });
      return {
        trackId: track.id, name: track.name, color: track.color,
        density: density, noteDensity: noteDensity,
        maxNotes: Math.max.apply(null, noteDensity.concat([0]))
      };
    });
    return {
      totalBeats: total, buckets: count, bucketBeats: bucketBeats,
      tracks: tracks,
      sections: sortSections(project).map(function (s) {
        return {
          name: s.name, kind: s.kind, color: s.color,
          startRatio: s.startBeat / total,
          endRatio: (s.startBeat + s.lengthBeats) / total
        };
      }),
      loop: project.loop ? {
        startRatio: project.loop.start / total,
        endRatio: project.loop.end / total,
        enabled: project.loop.enabled
      } : null
    };
  }
  function minimapBeatAt(minimap, ratio) {
    return clamp(ratio, 0, 1) * minimap.totalBeats;
  }
  function minimapViewport(view, minimap) {
    var range = visibleBeatRange(view);
    return {
      startRatio: clamp(range.start / minimap.totalBeats, 0, 1),
      endRatio: clamp(range.end / minimap.totalBeats, 0, 1)
    };
  }

  // ---------- Clip 拖曳工作階段 ----------
  function beginClipDrag(view, project, x, y, opts) {
    opts = opts || {};
    var hit = hitTestClip(view, project, x, y, opts);
    if (!hit || !hit.clip) {
      return {
        kind: 'region', startX: x, startY: y,
        startBeat: xToBeat(view, x), startTrackId: hit ? hit.trackId : null,
        originalProject: cloneProject(project)
      };
    }
    return {
      kind: hit.zone === 'left' ? 'trim-left'
        : (hit.zone === 'right' ? 'trim-right' : 'move'),
      clipId: hit.clip.id,
      trackId: hit.trackId,
      startX: x, startY: y,
      startBeat: hit.beat,
      clipStartBeat: hit.clip.startBeat,
      duplicate: !!opts.duplicate,
      loopExtend: !!opts.loopExtend,
      originalProject: cloneProject(project),
      moved: false
    };
  }
  function updateClipDrag(view, session, x, y, opts) {
    opts = opts || {};
    var dBeat = xToBeat(view, x) - session.startBeat;
    if (Math.abs(x - session.startX) > 2 || Math.abs(y - session.startY) > 2) {
      session.moved = true;
    }
    var project = session.originalProject;
    if (session.kind === 'region') {
      var endBeat = xToBeat(view, x);
      session.region = makeRegion(
        snapBeatToGrid(view, session.startBeat, project),
        snapBeatToGrid(view, endBeat, project),
        null);
      return project;
    }
    var found = findClip(project, session.clipId);
    if (!found) return project;
    if (session.kind === 'move') {
      var targetRow = trackAtY(project, y, opts);
      var toTrackId = targetRow ? targetRow.trackId : session.trackId;
      var toBeat = snapBeatToGrid(view,
        session.clipStartBeat + dBeat, project);
      var base = project, clipId = session.clipId;
      if (session.duplicate) {
        var dup = duplicateClip(project, session.clipId, 0, session.trackId,
          'overlap-trim');
        base = dup.project;
        var dupFound = findClip(base, session.clipId);
        // 複本是新 id：找同起點的另一 clip
        var track = findTrack(base, session.trackId);
        var copy = (track.clips || []).filter(function (c) {
          return c.id !== session.clipId &&
            Math.abs(c.startBeat - session.clipStartBeat) < 1e-9;
        })[0];
        if (copy) clipId = copy.id;
        session.resultClipId = clipId;
        void dupFound;
      }
      var moved = moveClip(base, clipId, toTrackId, toBeat,
        opts.mode || 'overlap-trim');
      session.preview = moved.ok ? moved.project : base;
      return session.preview;
    }
    // trim
    var edge = session.kind === 'trim-left' ? 'left' : 'right';
    var snappedDelta = view.snapEnabled
      ? Math.round(dBeat / view.gridBeats) * view.gridBeats
      : dBeat;
    var next = cloneProject(project);
    var track2 = findTrack(next, found.track.id);
    track2.clips = track2.clips.map(function (c) {
      return c.id === session.clipId
        ? trimClip(c, edge, snappedDelta, { loopExtend: session.loopExtend })
        : c;
    });
    session.preview = next;
    return next;
  }
  function endClipDrag(session) {
    var labels = {
      move: session.duplicate ? '複製片段' : '移動片段',
      'trim-left': '修剪片段開頭',
      'trim-right': session.loopExtend ? '迴圈延伸片段' : '修剪片段結尾',
      region: '選取區域'
    };
    return {
      project: session.preview || session.originalProject,
      region: session.region || null,
      label: labels[session.kind] || '編輯片段',
      changed: !!session.moved && session.kind !== 'region'
    };
  }

  // ---------- 歷史（undo/redo，project 快照） ----------
  function createHistory(limit) {
    return { undoStack: [], redoStack: [], limit: limit || 100 };
  }
  function makeOp(label, beforeProject, afterProject) {
    var before = cloneProject(beforeProject);
    var after = cloneProject(afterProject);
    return {
      label: label || '編輯',
      before: before, after: after,
      apply: function () { return cloneProject(after); },
      revert: function () { return cloneProject(before); }
    };
  }
  function historyPush(hist, op) {
    hist.undoStack.push(op);
    if (hist.undoStack.length > hist.limit) hist.undoStack.shift();
    hist.redoStack = [];
    return op;
  }
  function historyUndo(hist) {
    var op = hist.undoStack.pop();
    if (!op) return null;
    hist.redoStack.push(op);
    return { project: op.revert(), label: op.label };
  }
  function historyRedo(hist) {
    var op = hist.redoStack.pop();
    if (!op) return null;
    hist.undoStack.push(op);
    return { project: op.apply(), label: op.label };
  }
  function performOp(hist, project, label, fn) {
    var result = fn(cloneProject(project));
    var after = result && result.project ? result.project : result;
    var op = makeOp(label, project, after);
    historyPush(hist, op);
    return { project: after, op: op, result: result };
  }

  // ---------- 驗證 / 統計 / 整理 ----------
  function validateProject(project) {
    var issues = [];
    if (!project) return [{ level: 'error', message: '專案為空' }];
    var clipIds = {}, trackIds = {};
    (project.tracks || []).forEach(function (track) {
      if (trackIds[track.id]) {
        issues.push({ level: 'error', message: '軌道 id 重複：' + track.id });
      }
      trackIds[track.id] = true;
      if (trackHasOverlap(track)) {
        issues.push({ level: 'warn', message: '軌道「' + track.name + '」有重疊片段' });
      }
      (track.clips || []).forEach(function (clip) {
        if (clipIds[clip.id]) {
          issues.push({ level: 'error', message: '片段 id 重複：' + clip.id });
        }
        clipIds[clip.id] = true;
        if (clip.startBeat < 0) {
          issues.push({ level: 'error', message: '片段「' + clip.name + '」起點為負' });
        }
        if (clip.lengthBeats <= 0) {
          issues.push({ level: 'error', message: '片段「' + clip.name + '」長度不合法' });
        }
        (clip.notes || []).forEach(function (n) {
          if (n.pitch < 0 || n.pitch > 127) {
            issues.push({ level: 'warn', message: '片段「' + clip.name + '」有超出範圍的音高' });
          }
        });
      });
    });
    if (project.loop && project.loop.end <= project.loop.start) {
      issues.push({ level: 'warn', message: '迴圈區域不合法' });
    }
    return issues;
  }
  function projectStats(project) {
    var clipCount = 0, noteCount = 0, mutedClips = 0;
    (project.tracks || []).forEach(function (track) {
      clipCount += (track.clips || []).length;
      (track.clips || []).forEach(function (clip) {
        if (clip.muted) mutedClips++;
        noteCount += (clip.notes || []).length * Math.max(1, clip.loopCount || 1);
      });
    });
    var end = projectEndBeat(project);
    return {
      trackCount: (project.tracks || []).length,
      clipCount: clipCount,
      noteCount: noteCount,
      mutedClips: mutedClips,
      totalBeats: end,
      totalBars: Math.ceil(end / beatsPerBar(project)),
      durationSeconds: projectDurationSeconds(project),
      durationLabel: formatTime(projectDurationSeconds(project)),
      bpm: project.bpm,
      sectionCount: (project.sections || []).length,
      markerCount: (project.markers || []).length,
      collisions: allCollisions(project).length
    };
  }
  // 把所有 clip 起點量化到格線。
  function quantizeClips(project, gridBeats, trackIds) {
    var next = cloneProject(project);
    next.tracks.forEach(function (track) {
      if (trackIds && trackIds.indexOf(track.id) < 0) return;
      track.clips = sortClips((track.clips || []).map(function (clip) {
        var c = cloneClip(clip);
        c.startBeat = Math.max(0, Math.round(c.startBeat / gridBeats) * gridBeats);
        return c;
      }));
    });
    return next;
  }
  // 整理軌道：消除重疊（依 overlap-trim 重新放置）。
  function consolidateTrack(track) {
    var sorted = sortClips(track.clips || []);
    var empty = cloneTrack(track);
    empty.clips = [];
    var current = empty;
    sorted.forEach(function (clip) {
      var placed = placeClip(current, clip, 'overlap-trim');
      current = placed.track;
    });
    return current;
  }
  function removeEmptyClips(project) {
    var next = cloneProject(project);
    var removed = 0;
    next.tracks.forEach(function (track) {
      var before = track.clips.length;
      track.clips = track.clips.filter(function (clip) {
        return (clip.notes && clip.notes.length) || clip.audioRef;
      });
      removed += before - track.clips.length;
    });
    return { project: next, removed: removed };
  }
  function removeEmptyTracks(project) {
    var next = cloneProject(project);
    var before = next.tracks.length;
    next.tracks = next.tracks.filter(function (track) {
      return track.type === 'folder' || (track.clips && track.clips.length);
    });
    return { project: next, removed: before - next.tracks.length };
  }
  // 依名稱/顏色批次重新命名 clips（加序號）。
  function renameClipsSequential(project, trackId, prefix) {
    var next = cloneProject(project);
    var track = findTrack(next, trackId);
    if (!track) return next;
    track.clips = sortClips(track.clips).map(function (clip, i) {
      var c = cloneClip(clip);
      c.name = (prefix || track.name) + ' ' + (i + 1);
      return c;
    });
    return next;
  }
  function setClipColor(project, clipId, color) {
    var next = cloneProject(project);
    var found = findClip(next, clipId);
    if (found) found.clip.color = color;
    return next;
  }
  function setClipsMuted(project, clipIds, muted) {
    var next = cloneProject(project);
    var set = {};
    (clipIds || []).forEach(function (id) { set[id] = true; });
    next.tracks.forEach(function (track) {
      track.clips.forEach(function (clip) {
        if (set[clip.id]) clip.muted = !!muted;
      });
    });
    return next;
  }
  // 匯出編曲摘要（文字，給 UI/檔案匯出）。
  function exportSummaryText(project) {
    var stats = projectStats(project);
    var lines = [];
    lines.push('專案：' + project.name);
    lines.push('速度：' + project.bpm + ' BPM　拍號：' +
      project.timeSig.num + '/' + project.timeSig.den);
    lines.push('長度：' + stats.totalBars + ' 小節（' + stats.durationLabel + '）');
    lines.push('軌道：' + stats.trackCount + '　片段：' + stats.clipCount +
      '　音符：' + stats.noteCount);
    lines.push('');
    lines.push('段落：');
    sortSections(project).forEach(function (s) {
      lines.push('  ' + formatBarBeat(project, s.startBeat) + '　' + s.name +
        '（' + (s.lengthBeats / beatsPerBar(project)) + ' 小節' +
        (s.repeats > 1 ? ' ×' + s.repeats : '') + '）');
    });
    lines.push('');
    lines.push('軌道明細：');
    (project.tracks || []).forEach(function (track) {
      lines.push('  ' + track.name + ' [' + track.type + '] ' +
        (track.clips || []).length + ' 個片段' +
        (track.mute ? '（靜音）' : '') + (track.solo ? '（獨奏）' : ''));
    });
    return lines.join('\n');
  }
  // 鍵盤快捷鍵對應。
  var SHORTCUTS = [
    { keys: 'space', action: 'play-pause', label: '播放/暫停' },
    { keys: 'r', action: 'record', label: '錄音' },
    { keys: 'l', action: 'toggle-loop', label: '迴圈開關' },
    { keys: 'ctrl+d', action: 'duplicate', label: '複製片段' },
    { keys: 'ctrl+e', action: 'split-at-playhead', label: '在播放頭切割' },
    { keys: 'ctrl+j', action: 'merge', label: '合併片段' },
    { keys: 'm', action: 'toggle-mute-clip', label: '片段靜音切換' },
    { keys: 'ctrl+shift+m', action: 'add-marker', label: '新增標記' },
    { keys: 'home', action: 'go-start', label: '回到開頭' },
    { keys: 'end', action: 'go-end', label: '跳到結尾' },
    { keys: 'ctrl+z', action: 'undo', label: '復原' },
    { keys: 'ctrl+shift+z', action: 'redo', label: '重做' },
    { keys: 'ctrl+a', action: 'select-all-clips', label: '全選片段' },
    { keys: 'delete', action: 'delete-clips', label: '刪除片段' },
    { keys: 'ctrl+t', action: 'add-track', label: '新增軌道' },
    { keys: 'z', action: 'zoom-fit', label: '縮放至符合' }
  ];
  function shortcutList() {
    return SHORTCUTS.map(function (s) {
      return { keys: s.keys, action: s.action, label: s.label };
    });
  }
  function resolveShortcut(eventLike) {
    if (!eventLike || !eventLike.key) return null;
    var key = String(eventLike.key).toLowerCase();
    if (key === ' ') key = 'space';
    var parts = [];
    if (eventLike.ctrlKey || eventLike.metaKey) parts.push('ctrl');
    if (eventLike.shiftKey && key.length === 1 && (eventLike.ctrlKey || eventLike.metaKey)) {
      parts.push('shift');
    } else if (eventLike.shiftKey && key.length > 1) {
      parts.push('shift');
    }
    parts.push(key);
    var combo = parts.join('+');
    for (var i = 0; i < SHORTCUTS.length; i++) {
      if (SHORTCUTS[i].keys === combo) return SHORTCUTS[i].action;
    }
    return null;
  }

  // ---------- Clip 選取與對齊 ----------
  function createSelection() { return { clipIds: {}, anchorId: null }; }
  function selectClips(sel, ids, mode) {
    if (mode !== 'add') sel.clipIds = {};
    (ids || []).forEach(function (id) { sel.clipIds[id] = true; });
    if (ids && ids.length) sel.anchorId = ids[ids.length - 1];
    return Object.keys(sel.clipIds);
  }
  function toggleClipSelection(sel, id) {
    if (sel.clipIds[id]) delete sel.clipIds[id];
    else sel.clipIds[id] = true;
    sel.anchorId = id;
    return Object.keys(sel.clipIds);
  }
  function clearClipSelection(sel) {
    sel.clipIds = {};
    sel.anchorId = null;
    return [];
  }
  function selectedClipIds(sel) { return Object.keys(sel.clipIds); }
  function selectAllClips(sel, project, trackId) {
    var ids = [];
    (project.tracks || []).forEach(function (track) {
      if (trackId && track.id !== trackId) return;
      (track.clips || []).forEach(function (clip) { ids.push(clip.id); });
    });
    return selectClips(sel, ids);
  }
  function selectClipsInRegion(sel, project, region, mode) {
    var ids = clipsInRegion(project, region).map(function (h) { return h.clip.id; });
    return selectClips(sel, ids, mode);
  }
  // 整批移動選取 clips（保持相對位置，夾在 >=0）。
  function moveSelectedClips(project, clipIds, dBeat, dTracks, mode) {
    var found = (clipIds || []).map(function (id) { return findClip(project, id); })
      .filter(Boolean);
    if (!found.length) return { ok: false, project: project, reason: '無選取片段' };
    var minStart = Math.min.apply(null, found.map(function (f) {
      return f.clip.startBeat;
    }));
    var applied = Math.max(-minStart, dBeat);
    var trackIndex = {};
    project.tracks.forEach(function (t, i) { trackIndex[t.id] = i; });
    var next = cloneProject(project);
    var moving = found.map(function (f) {
      var clip = cloneClip(f.clip);
      clip.startBeat += applied;
      var dstIdx = clamp(trackIndex[f.track.id] + num(dTracks, 0),
        0, next.tracks.length - 1);
      return { clip: clip, dstTrackId: next.tracks[dstIdx].id };
    });
    var idSet = {};
    clipIds.forEach(function (id) { idSet[id] = true; });
    next.tracks.forEach(function (track) {
      track.clips = track.clips.filter(function (c) { return !idSet[c.id]; });
    });
    moving.forEach(function (m) {
      var track = findTrack(next, m.dstTrackId);
      var placed = placeClip(track, m.clip, mode || 'overlap-trim');
      if (placed.ok) {
        next.tracks[next.tracks.indexOf(track)] = placed.track;
      }
    });
    return { ok: true, project: next, appliedBeat: applied };
  }
  function deleteSelectedClips(project, clipIds) {
    var next = cloneProject(project);
    var set = {};
    (clipIds || []).forEach(function (id) { set[id] = true; });
    var removed = 0;
    next.tracks.forEach(function (track) {
      var before = track.clips.length;
      track.clips = track.clips.filter(function (c) { return !set[c.id]; });
      removed += before - track.clips.length;
    });
    return { project: next, removed: removed };
  }
  function duplicateSelectedClips(project, clipIds, offsetBeats, mode) {
    var found = (clipIds || []).map(function (id) { return findClip(project, id); })
      .filter(Boolean);
    if (!found.length) return { ok: false, project: project, reason: '無選取片段' };
    var span = Math.max.apply(null, found.map(function (f) { return clipEnd(f.clip); })) -
      Math.min.apply(null, found.map(function (f) { return f.clip.startBeat; }));
    var offset = num(offsetBeats, span);
    var next = cloneProject(project);
    var newIds = [];
    found.forEach(function (f) {
      var copy = cloneClip(f.clip);
      copy.id = nextId('clip');
      copy.startBeat += offset;
      var track = findTrack(next, f.track.id);
      var placed = placeClip(track, copy, mode || 'overlap-trim');
      if (placed.ok) {
        next.tracks[next.tracks.indexOf(track)] = placed.track;
        newIds.push(copy.id);
      }
    });
    return { ok: true, project: next, newIds: newIds };
  }
  // 對齊：start（齊頭）/ end（齊尾）/ center。
  function alignClips(project, clipIds, align) {
    var found = (clipIds || []).map(function (id) { return findClip(project, id); })
      .filter(Boolean);
    if (found.length < 2) return project;
    var target;
    if (align === 'end') {
      target = Math.max.apply(null, found.map(function (f) { return clipEnd(f.clip); }));
    } else if (align === 'center') {
      var starts = found.map(function (f) { return f.clip.startBeat; });
      var ends = found.map(function (f) { return clipEnd(f.clip); });
      target = (Math.min.apply(null, starts) + Math.max.apply(null, ends)) / 2;
    } else {
      target = Math.min.apply(null, found.map(function (f) { return f.clip.startBeat; }));
    }
    var next = cloneProject(project);
    found.forEach(function (f) {
      var loc = findClip(next, f.clip.id);
      if (!loc) return;
      if (align === 'end') loc.clip.startBeat = target - clipDuration(loc.clip);
      else if (align === 'center') {
        loc.clip.startBeat = Math.max(0, target - clipDuration(loc.clip) / 2);
      } else loc.clip.startBeat = target;
    });
    next.tracks.forEach(function (t) { t.clips = sortClips(t.clips); });
    return next;
  }
  // 均分間距（同軌 clips 依序等距排列）。
  function distributeClips(project, clipIds) {
    var found = (clipIds || []).map(function (id) { return findClip(project, id); })
      .filter(Boolean)
      .sort(function (a, b) { return a.clip.startBeat - b.clip.startBeat; });
    if (found.length < 3) return project;
    var first = found[0].clip.startBeat;
    var lastEnd = clipEnd(found[found.length - 1].clip);
    var totalClipLen = found.reduce(function (sum, f) {
      return sum + clipDuration(f.clip);
    }, 0);
    var gap = Math.max(0, (lastEnd - first - totalClipLen) / (found.length - 1));
    var next = cloneProject(project);
    var cursor = first;
    found.forEach(function (f) {
      var loc = findClip(next, f.clip.id);
      if (loc) {
        loc.clip.startBeat = cursor;
        cursor += clipDuration(loc.clip) + gap;
      }
    });
    next.tracks.forEach(function (t) { t.clips = sortClips(t.clips); });
    return next;
  }
  // 在播放頭切割所有（或選取）跨越的 clips。
  function splitAllAtBeat(project, beat, clipIds) {
    var next = cloneProject(project);
    var set = clipIds ? {} : null;
    if (set) clipIds.forEach(function (id) { set[id] = true; });
    var splitCount = 0;
    next.tracks.forEach(function (track) {
      var out = [];
      (track.clips || []).forEach(function (clip) {
        if ((!set || set[clip.id]) &&
            clip.startBeat < beat && clipEnd(clip) > beat) {
          var parts = splitClip(clip, beat);
          if (parts) {
            out.push(parts.left, parts.right);
            splitCount++;
            return;
          }
        }
        out.push(clip);
      });
      track.clips = sortClips(out);
    });
    return { project: next, splitCount: splitCount };
  }
  // 微調選取 clips（鍵盤）。
  function nudgeClips(project, clipIds, dBeat) {
    return moveSelectedClips(project, clipIds, dBeat, 0, 'overlap-trim');
  }
  // 把 clip 內容音符轉成絕對時間事件（播放排程用，含 loop 與 gain）。
  function clipNoteEvents(project, track, clip, fromBeat, toBeat) {
    var events = [];
    if (clip.muted || track.mute) return events;
    var loops = Math.max(1, clip.loopCount || 1);
    for (var l = 0; l < loops; l++) {
      var offset = clip.startBeat + l * clip.lengthBeats;
      (clip.notes || []).forEach(function (n) {
        var start = offset + n.start;
        if (fromBeat != null && start + n.length <= fromBeat) return;
        if (toBeat != null && start >= toBeat) return;
        events.push({
          trackId: track.id, clipId: clip.id,
          pitch: clamp(n.pitch + (clip.transpose || 0), 0, 127),
          startBeat: start, endBeat: start + n.length,
          velocity: n.velocity,
          gain: clipGainAt(clip, start) *
            automationValueAt(track, 'volume', start),
          pan: automationValueAt(track, 'pan', start)
        });
      });
    }
    return events.sort(function (a, b) { return a.startBeat - b.startBeat; });
  }
  function projectNoteEvents(project, fromBeat, toBeat) {
    var events = [];
    (project.tracks || []).forEach(function (track) {
      var state = effectiveTrackState(project, track.id);
      if (!state || !state.audible) return;
      (track.clips || []).forEach(function (clip) {
        events = events.concat(clipNoteEvents(project, track, clip, fromBeat, toBeat));
      });
    });
    return events.sort(function (a, b) {
      return a.startBeat - b.startBeat || a.pitch - b.pitch;
    });
  }

  // ---------- 公開 API ----------
  KOS.daw.timeline = {
    nextId: nextId, makeRng: makeRng,
    // 模型
    trackTypeList: trackTypeList, CLIP_COLORS: CLIP_COLORS,
    makeClip: makeClip, cloneClip: cloneClip, clipEnd: clipEnd,
    clipContentEnd: clipContentEnd, clipDuration: clipDuration,
    sortClips: sortClips, makeTrack: makeTrack, cloneTrack: cloneTrack,
    makeProject: makeProject, cloneProject: cloneProject,
    beatsPerBar: beatsPerBar, findTrack: findTrack, findClip: findClip,
    projectEndBeat: projectEndBeat, projectLengthBars: projectLengthBars,
    // 碰撞/放置
    rangesOverlap: rangesOverlap, clipsOverlap: clipsOverlap,
    findCollisions: findCollisions, trackHasOverlap: trackHasOverlap,
    allCollisions: allCollisions, placeClip: placeClip,
    addClipToProject: addClipToProject, removeClip: removeClip,
    moveClip: moveClip, duplicateClip: duplicateClip,
    findFreeSlot: findFreeSlot, gapsInTrack: gapsInTrack,
    // clip 編輯
    splitClip: splitClip, splitClipInProject: splitClipInProject,
    mergeClips: mergeClips, mergeClipsInProject: mergeClipsInProject,
    trimClip: trimClip, setLoopCount: setLoopCount, flattenLoop: flattenLoop,
    stretchClip: stretchClip, reverseClip: reverseClip,
    transposeClip: transposeClip, setClipGain: setClipGain,
    setClipFades: setClipFades, fadeCurveList: fadeCurveList,
    clipGainAt: clipGainAt, crossfadeClips: crossfadeClips,
    addGainPoint: addGainPoint, moveGainPoint: moveGainPoint,
    deleteGainPoint: deleteGainPoint, gainEnvelopeDbAt: gainEnvelopeDbAt,
    sampleGainEnvelope: sampleGainEnvelope,
    // 區域/ripple
    makeRegion: makeRegion, regionLength: regionLength,
    clipsInRegion: clipsInRegion, regionStats: regionStats,
    copyRegion: copyRegion, pasteRegion: pasteRegion,
    deleteRegion: deleteRegion, silenceRegion: silenceRegion,
    shiftClipsAfter: shiftClipsAfter, rippleDelete: rippleDelete,
    insertTime: insertTime, duplicateSection: duplicateSection,
    repeatRegion: repeatRegion, snapRegionToBars: snapRegionToBars,
    // 標記/段落
    sectionKindList: sectionKindList, sectionKind: sectionKind,
    addMarker: addMarker, moveMarker: moveMarker, renameMarker: renameMarker,
    deleteMarker: deleteMarker, markerAt: markerAt, nextMarker: nextMarker,
    prevMarker: prevMarker, addSection: addSection,
    updateSection: updateSection, deleteSection: deleteSection,
    sectionAt: sectionAt, sortSections: sortSections,
    expandArrangement: expandArrangement,
    flattenArrangement: flattenArrangement,
    songFormList: songFormList, applySongForm: applySongForm,
    arrangementSummary: arrangementSummary,
    // 速度/拍號
    addTempoPoint: addTempoPoint, moveTempoPoint: moveTempoPoint,
    deleteTempoPoint: deleteTempoPoint, bpmAtBeat: bpmAtBeat,
    beatToSeconds: beatToSeconds, secondsToBeat: secondsToBeat,
    formatTime: formatTime, projectDurationSeconds: projectDurationSeconds,
    tempoRamp: tempoRamp, tapTempo: tapTempo,
    addTimeSigPoint: addTimeSigPoint, deleteTimeSigPoint: deleteTimeSigPoint,
    timeSigAtBeat: timeSigAtBeat, beatsPerBarAt: beatsPerBarAt,
    barList: barList, beatToBarBeat: beatToBarBeat,
    barBeatToBeat: barBeatToBeat, formatBarBeat: formatBarBeat,
    metronomeClicks: metronomeClicks, countIn: countIn,
    // loop/punch/takes
    setLoop: setLoop, loopLength: loopLength, moveLoop: moveLoop,
    resizeLoop: resizeLoop, doubleLoop: doubleLoop, halveLoop: halveLoop,
    loopToSection: loopToSection, loopToSelection: loopToSelection,
    toggleLoop: toggleLoop, advancePlayhead: advancePlayhead,
    setPunch: setPunch, isInPunch: isInPunch,
    applyPunchRecording: applyPunchRecording,
    addTake: addTake, removeTake: removeTake, rateTake: rateTake,
    setCompRegion: setCompRegion, clearCompRegions: clearCompRegions,
    compRegionAt: compRegionAt, flattenComp: flattenComp,
    applyCompToTrack: applyCompToTrack, cycleRecordTakes: cycleRecordTakes,
    bestTake: bestTake,
    // freeze/bounce/資料夾
    freezeTrackDescriptor: freezeTrackDescriptor,
    bounceDescriptor: bounceDescriptor, setTrackFrozen: setTrackFrozen,
    createFolder: createFolder, addToFolder: addToFolder,
    removeFromFolder: removeFromFolder, folderChildren: folderChildren,
    visibleTracks: visibleTracks, toggleFolder: toggleFolder,
    effectiveTrackState: effectiveTrackState, moveTrack: moveTrack,
    addTrack: addTrack, deleteTrack: deleteTrack,
    duplicateTrack: duplicateTrack,
    // 自動化
    automationParamList: automationParamList, automationParam: automationParam,
    getAutomationLane: getAutomationLane, setAutomationLane: setAutomationLane,
    addAutomationPoint: addAutomationPoint,
    moveAutomationPoint: moveAutomationPoint,
    deleteAutomationPoint: deleteAutomationPoint,
    clearAutomation: clearAutomation, automationCurveT: automationCurveT,
    automationValueAt: automationValueAt, sampleAutomation: sampleAutomation,
    automationValueToY: automationValueToY,
    automationYToValue: automationYToValue,
    hitTestAutomationPoint: hitTestAutomationPoint,
    dragAutomationRange: dragAutomationRange,
    generateLfoAutomation: generateLfoAutomation,
    automationRamp: automationRamp, simplifyAutomation: simplifyAutomation,
    scaleAutomation: scaleAutomation, copyAutomation: copyAutomation,
    // 檢視幾何
    createView: createView, beatToX: beatToX, xToBeat: xToBeat,
    visibleBeatRange: visibleBeatRange, zoomAt: zoomAt, scrollBy: scrollBy,
    followPlayhead: followPlayhead, snapBeatToGrid: snapBeatToGrid,
    rulerTicks: rulerTicks, trackRows: trackRows, trackAtY: trackAtY,
    clipRect: clipRect, hitTestClip: hitTestClip, seekBeat: seekBeat,
    nudgePlayhead: nudgePlayhead, playheadInfo: playheadInfo,
    zoomToFit: zoomToFit, zoomToClips: zoomToClips, zoomPreset: zoomPreset,
    minimapData: minimapData, minimapBeatAt: minimapBeatAt,
    minimapViewport: minimapViewport,
    // 拖曳/歷史
    beginClipDrag: beginClipDrag, updateClipDrag: updateClipDrag,
    endClipDrag: endClipDrag, createHistory: createHistory, makeOp: makeOp,
    historyPush: historyPush, historyUndo: historyUndo,
    historyRedo: historyRedo, performOp: performOp,
    // 驗證/統計/整理
    validateProject: validateProject, projectStats: projectStats,
    quantizeClips: quantizeClips, consolidateTrack: consolidateTrack,
    removeEmptyClips: removeEmptyClips, removeEmptyTracks: removeEmptyTracks,
    renameClipsSequential: renameClipsSequential, setClipColor: setClipColor,
    setClipsMuted: setClipsMuted, exportSummaryText: exportSummaryText,
    shortcutList: shortcutList, resolveShortcut: resolveShortcut,
    // 選取/對齊/事件
    createSelection: createSelection, selectClips: selectClips,
    toggleClipSelection: toggleClipSelection,
    clearClipSelection: clearClipSelection, selectedClipIds: selectedClipIds,
    selectAllClips: selectAllClips, selectClipsInRegion: selectClipsInRegion,
    moveSelectedClips: moveSelectedClips,
    deleteSelectedClips: deleteSelectedClips,
    duplicateSelectedClips: duplicateSelectedClips,
    alignClips: alignClips, distributeClips: distributeClips,
    splitAllAtBeat: splitAllAtBeat, nudgeClips: nudgeClips,
    clipNoteEvents: clipNoteEvents, projectNoteEvents: projectNoteEvents
  };
})();
