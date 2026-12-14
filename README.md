# WhiskyBoss Everything — 第 1002 個網站

**Live: https://whiskyboss.github.io/whiskyboss-everything/**

The 300,000-line challenge that landed at **633,774 lines** (HTML + CSS + JS,
612,073 non-blank, zero dependencies, no build step). A complete platform
built on WhiskyBoss OS (#1001): 73 apps, one shared virtual filesystem,
everything interoperates.

## What's inside

- **WhiskyBoss OS core** — boot, window manager, desktop/taskbar/start menu,
  notifications, persistent VFS, terminal (60 commands), file manager,
  editor, paint, calculator, music, minesweeper, sysmon, settings
- **OS 2.0** — user accounts/permissions, package manager, theme engine,
  widgets, control panel, clipboard manager, backup/restore, and 30+ apps
  (calendar, mail, notes, kanban, pomodoro, maps, weather, stocks, e-books…)
- **WhiskyBoss Browser** — a browser inside the browser: HTML/CSS parsers,
  cascade, layout, paint, a JavaScript interpreter, devtools, and a fake
  kavalan:// web it renders itself
- **Game engine + WhiskyBoss RPG** — ECS/physics/particles/pathfinding engine,
  full action RPG: classes, skill trees, crafting, quests, dialogue,
  procedural dungeons, bosses
- **Voxelcraft** — Minecraft-like: 129 blocks, 804 recipes, 45 mobs,
  redstone with pistons, biomes/villages/strongholds, WebGL meshing
- **WhiskyBoss 文明** — grand-strategy 4X: hex map, cities, tech/civics,
  diplomacy AI, religion, wonders, eras, victory conditions
- **WhiskyBoss Studio (DAW)** — timeline, piano roll, synths, drum machine,
  sampler, effects, mixer, automation, WAV/MIDI export
- **Data suite** — SQL engine from scratch, git-like VCS with merge/diff,
  word processor + presentations
- **WhiskyBoss 主機 KC-8** — retro console: custom CPU (85 mnemonics),
  assembler/disassembler, PPU, sound chip, BASIC, sprite editor, 6 games
  written in its own assembly
- **AI 實驗室** — neural nets/CNN/RNN, genetic algorithms, RL, classic ML,
  NLP, computer vision, minimax/MCTS game AI
- **WhiskyBoss Lang 2.0** — modules, package registry, regex engine, parsers,
  crypto from scratch, Lisp dialect, formatter/linter, transpiler
- **Pro apps** — video editor, 3D modeler, CAD constraint sketcher,
  GIS map editor, circuit simulator (nodal analysis + oscilloscope)
- Plus the #1001 originals: WhiskyBoss Lang IDE + debugger, WhiskyBoss Sheet
  (149 functions), WhiskyBoss City simulator

Files persist in localStorage via the shared VFS: write code in the IDE,
run it in the terminal, export a city budget to the spreadsheet, commit it
with the VCS, query it with SQL.

## Tests

2,451 assertions across 18 suites + a boot smoke test that loads all
148 scripts and opens all 73 apps:

```sh
for t in tests/test-*.js; do node "$t"; done
```

## Disclaimer

Non-profit, educational use only. Simulated/estimated data is labelled 示意
and does not represent real data or professional advice; finance demos are
not investment advice. 未滿十八歲禁止飲酒。

## Copyright

Copyright (c) 2026 WhiskyBoss. All Rights Reserved.

No part of this work — source code, design, artwork, or text — may be
copied, modified, or redistributed without prior written permission.
See [LICENSE](LICENSE). Unauthorized use may result in DMCA takedown
requests and other legal remedies.
