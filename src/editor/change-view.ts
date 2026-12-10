// What the change marks say and where they move, without Monaco or the DOM: tested in Node.
import { blockLines, type ChangeBlock } from '../shared/line-diff.mjs'
import type { ChangeBlockRequest, ExplainSelection, FileBase } from '../models/protocol'

/** A request from the frame to the worker is at most 64 KiB of JSON; this leaves room for the rest. */
export const REQUEST_MAX_BYTES = 60 * 1024
/** At most this many blocks go with one explain; the worker refuses more. */
export const MAX_CHANGE_BLOCKS = 50

/** Why there are no marks, in one line, or null when the marks (or no changes) are shown. */
export function baseNote(base: FileBase): string | null {
  switch (base.status) {
    case 'not-git':
      return 'No change marks: this folder is not a Git repository.'
    case 'ignored':
    case 'unavailable':
      return `No change marks: ${base.reason ?? 'Git did not answer.'}`
    default:
      return null
  }
}

/**
 * The base for a file the worker could not place (no path): null while it is still being looked
 * for, then a note, so a file that gets no marks says why instead of showing nothing.
 */
export function unlocatedBase(locateAnswered: boolean): FileBase | null {
  return locateAnswered
    ? {
        status: 'unavailable',
        text: '',
        head: null,
        reason:
          "Code Explainer couldn't find this file in your projects (unsaved, or outside them), so there is no last commit to compare with."
      }
    : null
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

/**
 * The blocks sent with an explain: the first `MAX_CHANGE_BLOCKS` the selection touches, and how
 * many more were left out (the prompt says so).
 */
export function capBlocks<T>(touched: readonly T[]): { blocks: T[]; omitted: number } {
  return {
    blocks: touched.slice(0, MAX_CHANGE_BLOCKS),
    omitted: Math.max(0, touched.length - MAX_CHANGE_BLOCKS)
  }
}

const encoder = new TextEncoder()
const jsonBytes = (value: unknown): number => encoder.encode(JSON.stringify(value)).length

/** The first `keep` characters of `text`, ending at a line end when the kept part has one. */
function cutText(text: string, keep: number): string {
  let cut = text.slice(0, Math.max(0, keep))
  // Never half a surrogate pair (an emoji).
  if (/[\uD800-\uDBFF]$/.test(cut)) {
    cut = cut.slice(0, -1)
  }
  const lineEnd = cut.lastIndexOf('\n')
  return lineEnd > 0 && cut.length < text.length ? cut.slice(0, lineEnd) : cut
}

/** The largest per-field length that keeps the fields' total within `total` characters. */
function fairCap(lengths: readonly number[], total: number): number {
  let low = 0
  let high = Math.max(0, ...lengths)
  while (low < high) {
    const cap = Math.ceil((low + high) / 2)
    const kept = lengths.reduce((sum, length) => sum + Math.min(length, cap), 0)
    if (kept <= total) {
      low = cap
    } else {
      high = cap - 1
    }
  }
  return low
}

type ExplainInput = { selection: ExplainSelection }

/**
 * `input` cut to at most `maxBytes` of JSON (UTF-8), so the frame can send it: the longest texts
 * (a changed block's lines, the surroundings, the selection) are cut to the same length, at line
 * ends, and marked `trimmed`. Returned unchanged (the same object) when it already fits.
 */
export function fitExplainInput<T extends ExplainInput>(input: T, maxBytes = REQUEST_MAX_BYTES): T {
  let size = jsonBytes(input)
  if (size <= maxBytes) {
    return input
  }
  const change = input.selection.change
  const blocks: ChangeBlockRequest[] = change ? change.blocks.map((block) => ({ ...block })) : []
  const selection: ExplainSelection = {
    ...input.selection,
    ...(change ? { change: { ...change, blocks } } : {})
  }
  const fields = [
    ...blocks.map((block) => ({
      get: () => block.newText,
      set: (text: string) => {
        block.newText = text
        block.trimmed = true
      }
    })),
    {
      get: () => selection.surrounding,
      set: (text: string) => {
        selection.surrounding = text
      }
    },
    {
      get: () => selection.text,
      set: (text: string) => {
        selection.text = text
        selection.trimmed = true
      }
    }
  ]
  const fitted = { ...input, selection }
  // Each character is at least one byte, so dropping `over` characters drops at least `over`
  // bytes; a second round covers what cutting at line ends and JSON escapes leave.
  for (let round = 0; round < 8 && size > maxBytes; round++) {
    const lengths = fields.map((field) => field.get().length)
    const chars = lengths.reduce((sum, length) => sum + length, 0)
    if (chars === 0) {
      break
    }
    const cap = fairCap(lengths, Math.max(0, chars - (size - maxBytes)))
    fields.forEach((field, index) => {
      if (lengths[index] > cap) {
        field.set(cutText(field.get(), cap))
      }
    })
    size = jsonBytes(fitted)
  }
  return fitted
}

/** `run` once, `delayMs` after the last call of a burst (coming back fires focus and visibility). */
export function debounced(run: () => void, delayMs: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  return () => {
    clearTimeout(timer)
    timer = setTimeout(run, delayMs)
  }
}

/** A gate that opens at most once per `intervalMs`: true when the caller may go ahead. */
export function rateLimit(intervalMs: number, now: () => number = Date.now): () => boolean {
  let last = Number.NEGATIVE_INFINITY
  return () => {
    const time = now()
    if (time - last < intervalMs) {
      return false
    }
    last = time
    return true
  }
}
