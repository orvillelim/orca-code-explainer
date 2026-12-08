// What the change marks say and where they move, without Monaco or the DOM: tested in Node.
import { blockLines, type ChangeBlock } from '../shared/line-diff.mjs'
import type { FileBase } from '../protocol'

/** Why there are no marks, in one line, or null when the marks (or no changes) are shown. */
export function baseNote(base: FileBase): string | null {
  switch (base.status) {
    case 'not-git':
      return 'No change marks: this folder is not a Git repository.'
    case 'unavailable':
      return `No change marks: ${base.reason ?? 'Git did not answer.'}`
    default:
      return null
  }
}

/** "Change 2 of 5", or the count alone when the cursor is in no block. */
export function changeLabel(index: number, total: number): string {
  if (total === 0) {
    return ''
  }
  return index >= 0
    ? `Change ${index + 1} of ${total}`
    : `${total} ${total === 1 ? 'change' : 'changes'}`
}

/** The block to go to from `line`: the next one after it, or the one before, wrapping around. */
export function stepBlock(blocks: readonly ChangeBlock[], line: number, direction: 1 | -1): number {
  if (blocks.length === 0) {
    return -1
  }
  if (direction === 1) {
    const next = blocks.findIndex((block) => blockLines(block)[0] > line)
    return next === -1 ? 0 : next
  }
  for (let index = blocks.length - 1; index >= 0; index--) {
    if (blockLines(blocks[index])[1] < line) {
      return index
    }
  }
  return blocks.length - 1
}

/**
 * The last line a selection really covers: one that ends at column 1 of a line (a whole-line
 * selection) does not include that line.
 */
export function lastSelectedLine(selection: {
  startLineNumber: number
  endLineNumber: number
  endColumn: number
}): number {
  return selection.endColumn === 1 && selection.endLineNumber > selection.startLineNumber
    ? selection.endLineNumber - 1
    : selection.endLineNumber
}
