// The lines changed between a file's committed text and the editor's buffer, as change blocks.
// The diff is Monaco's own (MIT, copied unchanged into vendor/monaco-editor), run with the options
// Orca's diff view uses: the default "advanced" algorithm, whitespace at line starts and ends
// ignored (Orca's default, "show whitespace changes" off), no moved blocks (DIFF_OPTIONS has the
// time limit). So the marks are the lines Orca's diff shows. Plain JS with relative imports only,
// so the editor frame and Node (tests, `orca plugin test`) share it; the worker needs only
// split-lines.mjs.
import { DefaultLinesDiffComputer } from '../../../vendor/monaco-editor/esm/vs/editor/common/diff/defaultLinesDiffComputer/defaultLinesDiffComputer.js'
import { modelLines, splitLines } from './split-lines.mjs'

export { modelLines, splitLines }

/**
 * Orca's diff view options (Monaco's DiffEditor defaults; Orca sets none of these), except the
 * time: Orca diffs in a worker thread for up to 5 s, the marks diff on the editor's own thread
 * after each pause in typing, so they stop at 1 s (then Monaco returns its best answer so far).
 * Of 1,828 real file changes, one took longer (5 s in Orca too).
 */
export const DIFF_OPTIONS = Object.freeze({
  ignoreTrimWhitespace: true,
  maxComputationTimeMs: 1000,
  computeMoves: false
})

/**
 * A block where the buffer differs from the committed text, in 1-based lines. As in a unified
 * diff, a side with no lines names the line before the gap: `newStart` 4 with `newLines` 0 means
 * lines were removed between lines 4 and 5 of the buffer (0: before line 1).
 * @typedef {{ kind: 'added' | 'modified' | 'deleted', oldStart: number, oldLines: number, newStart: number, newLines: number }} ChangeBlock
 */

/**
 * The change blocks from `oldText` (the committed text) to `newText` (the buffer), as Orca's diff
 * view finds them.
 * @param {string | readonly string[]} oldText the text, or its lines as `modelLines` gives them
 * @param {string | readonly string[]} newText
 * @returns {ChangeBlock[]}
 */
export function diffLines(oldText, newText) {
  const before = typeof oldText === 'string' ? modelLines(oldText) : [...oldText]
  const after = typeof newText === 'string' ? modelLines(newText) : [...newText]
  // A file new since the last commit (or emptied): Orca's diff view tints the whole file added
  // (or deleted), where Monaco's diff alone would call its first line modified.
  const empty = (lines) => lines.length === 0 || (lines.length === 1 && lines[0] === '')
  const content = (lines) => (lines.at(-1) === '' ? lines.length - 1 : lines.length)
  if (empty(before) || empty(after)) {
    if (empty(before) && empty(after)) {
      return []
    }
    return empty(before)
      ? [{ kind: 'added', oldStart: 0, oldLines: 0, newStart: 1, newLines: content(after) }]
      : [{ kind: 'deleted', oldStart: 1, oldLines: content(before), newStart: 0, newLines: 0 }]
  }
  const { changes } = new DefaultLinesDiffComputer().computeDiff(before, after, DIFF_OPTIONS)
  return changes.map(({ original, modified }) => {
    const oldLines = original.endLineNumberExclusive - original.startLineNumber
    const newLines = modified.endLineNumberExclusive - modified.startLineNumber
    return {
      kind: oldLines === 0 ? 'added' : newLines === 0 ? 'deleted' : 'modified',
      // Monaco names the line after an empty side; a unified diff names the one before it.
      oldStart: oldLines === 0 ? original.startLineNumber - 1 : original.startLineNumber,
      oldLines,
      newStart: newLines === 0 ? modified.startLineNumber - 1 : modified.startLineNumber,
      newLines
    }
  })
}

/** The 1-based buffer lines a block covers; a deletion covers the line its wedge sits on. */
export function blockLines(block) {
  if (block.newLines > 0) {
    return [block.newStart, block.newStart + block.newLines - 1]
  }
  const line = Math.max(1, block.newStart)
  return [line, line]
}

/**
 * The blocks a selection of buffer lines `[startLine, endLine]` touches. A deletion touches it
 * when its gap is inside the selection or right at its edge.
 * @param {ChangeBlock[]} blocks
 */
export function blocksTouching(blocks, startLine, endLine) {
  return blocks.filter((block) => {
    if (block.newLines > 0) {
      return block.newStart <= endLine && block.newStart + block.newLines - 1 >= startLine
    }
    return block.newStart >= startLine - 1 && block.newStart <= endLine
  })
}

/** The index of the block holding `line`, or -1. */
export function blockAt(blocks, line) {
  return blocks.findIndex((block) => {
    const [from, to] = blockLines(block)
    return line >= from && line <= to
  })
}
