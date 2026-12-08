// A small line diff (Myers) from a file's committed text to the editor's buffer, as change blocks.
// Plain JS so the editor frame and the Node tests share it.

/** Past this many differing lines the middle of the file counts as one changed block. */
const MAX_EDIT_DISTANCE = 1000

/** Lines as compared: CRLF and a BOM are ignored, and a final newline ends the last line. */
export function splitLines(text) {
  if (!text) {
    return []
  }
  const lines = text.replace(/^﻿/, '').split(/\r?\n/)
  if (lines[lines.length - 1] === '') {
    lines.pop()
  }
  return lines
}

/**
 * The shortest edit script from `a` to `b` (arrays of numbers), as `[aIndex, bIndex]` pairs of
 * matched lines, in order. Returns null when it needs more than `maxD` edits.
 */
function matchedPairs(a, b, maxD) {
  const n = a.length
  const m = b.length
  const max = Math.min(n + m, maxD)
  const offset = max + 1
  const v = new Int32Array(2 * max + 3)
  // trace[d]: the furthest x on each diagonal k in [-d-1, d+1] after d - 1 edits.
  const trace = []
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2))
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])
          ? v[offset + k + 1]
          : v[offset + k - 1] + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) {
        return backtrack(trace, d, n, m)
      }
    }
  }
  return null
}

/** Walks the saved rows back from (n, m) and collects the diagonals: the matched lines. */
function backtrack(trace, d, n, m) {
  const pairs = []
  let x = n
  let y = m
  for (let back = d; back > 0; back--) {
    const row = trace[back]
    const at = (k) => row[k + back + 1]
    const k = x - y
    const prevK = k === -back || (k !== back && at(k - 1) < at(k + 1)) ? k + 1 : k - 1
    const prevX = at(prevK)
    const prevY = prevX - prevK
    // The snake after the edit starts at (prevX, prevY + 1) for an insertion, else (prevX + 1, prevY).
    const snakeX = prevK === k + 1 ? prevX : prevX + 1
    while (x > snakeX) {
      x--
      y--
      pairs.push([x, y])
    }
    x = prevX
    y = prevY
  }
  while (x > 0 && y > 0) {
    x--
    y--
    pairs.push([x, y])
  }
  return pairs.reverse()
}

/**
 * A block where the buffer differs from the committed text, in 1-based lines. As in a unified
 * diff, a side with no lines names the line before the gap: `newStart` 4 with `newLines` 0 means
 * lines were removed between lines 4 and 5 of the buffer (0: before line 1).
 * @typedef {{ kind: 'added' | 'modified' | 'deleted', oldStart: number, oldLines: number, newStart: number, newLines: number }} ChangeBlock
 */

/**
 * Moves pure insertions and deletions as far down as their repeated lines allow, as git does, so
 * an added function shows as the new function, not as a shifted closing brace.
 */
function slideDown(blocks, oldIds, newIds) {
  for (const block of blocks) {
    if (block.kind === 'added') {
      while (true) {
        const first = block.newStart - 1
        const after = block.newStart - 1 + block.newLines
        const next = blocks.find((other) => other !== block && other.newStart - 1 === after)
        if (after >= newIds.length || next || newIds[first] !== newIds[after]) {
          break
        }
        block.newStart++
        block.oldStart++
      }
    } else if (block.kind === 'deleted') {
      while (true) {
        const first = block.oldStart - 1
        const after = block.oldStart - 1 + block.oldLines
        const next = blocks.find((other) => other !== block && other.oldStart - 1 === after)
        if (after >= oldIds.length || next || oldIds[first] !== oldIds[after]) {
          break
        }
        block.oldStart++
        block.newStart++
      }
    }
  }
  return blocks
}

/** The blocks between matched lines. Line numbers here are 0-based starts, fixed up after. */
function blocksBetween(pairs, n, m, offsetOld, offsetNew) {
  const blocks = []
  let ai = 0
  let bi = 0
  const push = (aEnd, bEnd) => {
    const oldLines = aEnd - ai
    const newLines = bEnd - bi
    if (oldLines === 0 && newLines === 0) {
      return
    }
    blocks.push({
      kind: oldLines === 0 ? 'added' : newLines === 0 ? 'deleted' : 'modified',
      // 1-based; an empty side names the line before the gap.
      oldStart: offsetOld + ai + (oldLines === 0 ? 0 : 1),
      oldLines,
      newStart: offsetNew + bi + (newLines === 0 ? 0 : 1),
      newLines
    })
  }
  for (const [a, b] of pairs) {
    push(a, b)
    ai = a + 1
    bi = b + 1
  }
  push(n, m)
  return blocks
}

/**
 * The change blocks from `oldText` (the committed text) to `newText` (the buffer).
 * @param {string} oldText
 * @param {string} newText
 * @returns {ChangeBlock[]}
 */
export function diffLines(oldText, newText) {
  const oldLines = splitLines(oldText)
  const newLines = splitLines(newText)
  // Lines as numbers: equal lines share an id, so comparing is cheap.
  const ids = new Map()
  const idOf = (line) => {
    let id = ids.get(line)
    if (id === undefined) {
      id = ids.size
      ids.set(line, id)
    }
    return id
  }
  const oldIds = oldLines.map(idOf)
  const newIds = newLines.map(idOf)
  // The common start and end need no search.
  let start = 0
  while (start < oldIds.length && start < newIds.length && oldIds[start] === newIds[start]) {
    start++
  }
  let endOld = oldIds.length
  let endNew = newIds.length
  while (endOld > start && endNew > start && oldIds[endOld - 1] === newIds[endNew - 1]) {
    endOld--
    endNew--
  }
  const a = oldIds.slice(start, endOld)
  const b = newIds.slice(start, endNew)
  if (a.length === 0 && b.length === 0) {
    return []
  }
  const pairs = matchedPairs(a, b, MAX_EDIT_DISTANCE) ?? []
  const blocks = blocksBetween(pairs, a.length, b.length, start, start)
  return slideDown(blocks, oldIds, newIds)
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
