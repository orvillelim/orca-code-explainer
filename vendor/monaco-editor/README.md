# Monaco's line diff, copied unchanged

These files are `monaco-editor` 0.55.1's `esm/vs/editor/common/diff/defaultLinesDiffComputer/` and the files it imports, copied unchanged (MIT, see `LICENSE`). They are the diff Orca's own diff view runs, so the change marks match it. They are copied because Orca loads a plugin's worker and tests without a bundler: only relative imports work there. `src/shared/change-highlight/line-diff.mjs` imports them.

To update them, copy the same files from the `monaco-editor` version in `package.json` and run `npm test` (the line-diff tests compare with a recording of Orca's own diff).
