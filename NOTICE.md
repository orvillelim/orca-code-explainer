# Third-party code

This plugin is MIT licensed (see `LICENSE`). It also contains or bundles:

| What | Where | License |
| --- | --- | --- |
| Source files from [Orca](https://github.com/stablyai/orca) (Monaco language registrations, TextMate highlighter, Mermaid config and sanitizer, editor zoom steps, color contrast helpers), copied unchanged | `vendor/orca/` | MIT, © 2026 Lovecast Inc. (`vendor/orca/LICENSE`) |
| GDScript, Godot resource and shader TextMate grammars from the [Godot VS Code plugin](https://github.com/godotengine/godot-vscode-plugin), as vendored by Orca's Godot syntax plugin | `grammars/godot/` | MIT, © 2016–2022 The Godot Engine community (`grammars/godot/LICENSE`) |
| The pattern for calling Orca's CLI from the worker (the app's fixed path tried before `PATH`, `execFile` with a timeout, keeping the JSON a refused command prints), adapted from the Goal panel plugin by orvillelim (`goal-panel/src/cli.ts`, MIT), itself adapted from [Regia](https://github.com/cryptosecco/orca-regia-plugin) (`src/fonti.ts`) | `worker/orca-cli.mjs` | MIT, © 2026 cryptosecco (Regia) |
| The line diff behind the change marks, ported to JavaScript from Git's xdiff (`xdiff/xprepare.c` and `xdiff/xdiffi.c`, Git v2.50.1: the Myers diff with its cost heuristics, the line cleanup and the indent heuristic), so the marks are the lines `git diff` shows. Like its source, this file is LGPL-2.1-or-later, not MIT | `src/shared/line-diff.mjs` (bundled into `dist/editor.js`) | LGPL-2.1-or-later, © Davide Libenzi (libxdiff) and the Git contributors. Full text in `LICENSES/LGPL-2.1.txt` (as Git ships it) |
| Monaco Editor, Mermaid, marked, DOMPurify, Shiki, vscode-oniguruma (npm packages, bundled into `dist/` by `build.mjs`) | `dist/` | MIT / Apache-2.0 / MPL-2.0 or Apache-2.0 (DOMPurify), as published by each project |

The files in `dist/` are build output of the sources in this repository (`node build.mjs`). They are minified for size, not to hide anything.
