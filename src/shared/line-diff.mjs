// SPDX-License-Identifier: LGPL-2.1-or-later
// Copyright (C) 2003 Davide Libenzi (LibXDiff) and the Git contributors; JavaScript port for this
// plugin. The license text is in LICENSES/LGPL-2.1.txt.
//
// A line diff from a file's committed text to the editor's buffer, as change blocks. It follows
// git's own diff (xdiff, the default Myers algorithm with the indent heuristic), so the blocks are
// the hunks `git diff` and Orca's Source Control show. Plain JS so the editor frame and the Node
// tests share it. Ported from git's xdiff (xprepare.c, xdiffi.c), which is LGPL-2.1-or-later; see
// NOTICE.md.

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

// xdiff's tuning, unchanged.
const XDL_KPDIS_RUN = 4
const XDL_MAX_EQLIMIT = 1024
const XDL_SIMSCAN_WINDOW = 100
const XDL_MAX_COST_MIN = 256
const XDL_HEUR_MIN_COST = 256
const XDL_SNAKE_CNT = 20
const XDL_K_HEUR = 4
const LINE_MAX = Number.MAX_SAFE_INTEGER

/** Integer square root approximation, as xdiff computes it. */
function bogosqrt(n) {
  let i = 1
  for (; n > 0; n = Math.floor(n / 4)) {
    i *= 2
  }
  return i
}

/** Whether a line that matches many times sits inside a run of lines that match nothing. */
function cleanMmatch(dis, i, s, e) {
  if (i - s > XDL_SIMSCAN_WINDOW) {
    s = i - XDL_SIMSCAN_WINDOW
  }
  if (e - i > XDL_SIMSCAN_WINDOW) {
    e = i + XDL_SIMSCAN_WINDOW
  }
  let rdis0 = 0
  let rpdis0 = 1
  for (let r = 1; i - r >= s; r++) {
    if (!dis[i - r]) {
      rdis0++
    } else if (dis[i - r] === 2) {
      rpdis0++
    } else {
      break
    }
  }
  if (rdis0 === 0) {
    return false
  }
  let rdis1 = 0
  let rpdis1 = 1
  for (let r = 1; i + r <= e; r++) {
    if (!dis[i + r]) {
      rdis1++
    } else if (dis[i + r] === 2) {
      rpdis1++
    } else {
      break
    }
  }
  if (rdis1 === 0) {
    return false
  }
  rdis1 += rdis0
  rpdis1 += rpdis0
  return rpdis1 * XDL_KPDIS_RUN < rpdis1 + rdis1
}

/** One side of the diff: line classes, `rchg` (1 = changed, with a 0 on each side). */
function sideOf(ids) {
  return { ids, nrec: ids.length, rchg: new Uint8Array(ids.length + 2), rindex: [], ha: [] }
}
const changed = (side, i) => side.rchg[i + 1]
const setChanged = (side, i, value) => {
  side.rchg[i + 1] = value
}

/** Divide and conquer: the split point of the middle snake, with xdiff's cost heuristics. */
function split(ha1, off1, lim1, ha2, off2, lim2, kvdf, kvdb, base, needMin, env) {
  const kf = (d) => kvdf[d + base]
  const kb = (d) => kvdb[d + base]
  const dmin = off1 - lim2
  const dmax = lim1 - off2
  const fmid = off1 - off2
  const bmid = lim1 - lim2
  const odd = (fmid - bmid) & 1
  let fmin = fmid
  let fmax = fmid
  let bmin = bmid
  let bmax = bmid
  kvdf[fmid + base] = off1
  kvdb[bmid + base] = lim1
  for (let ec = 1; ; ec++) {
    let gotSnake = false
    if (fmin > dmin) {
      kvdf[--fmin - 1 + base] = -1
    } else {
      ++fmin
    }
    if (fmax < dmax) {
      kvdf[++fmax + 1 + base] = -1
    } else {
      --fmax
    }
    for (let d = fmax; d >= fmin; d -= 2) {
      let i1 = kf(d - 1) >= kf(d + 1) ? kf(d - 1) + 1 : kf(d + 1)
      const prev1 = i1
      let i2 = i1 - d
      while (i1 < lim1 && i2 < lim2 && ha1[i1] === ha2[i2]) {
        i1++
        i2++
      }
      if (i1 - prev1 > env.snakeCnt) {
        gotSnake = true
      }
      kvdf[d + base] = i1
      if (odd && bmin <= d && d <= bmax && kb(d) <= i1) {
        return { i1, i2, minLo: true, minHi: true }
      }
    }
    if (bmin > dmin) {
      kvdb[--bmin - 1 + base] = LINE_MAX
    } else {
      ++bmin
    }
    if (bmax < dmax) {
      kvdb[++bmax + 1 + base] = LINE_MAX
    } else {
      --bmax
    }
    for (let d = bmax; d >= bmin; d -= 2) {
      let i1 = kb(d - 1) < kb(d + 1) ? kb(d - 1) : kb(d + 1) - 1
      const prev1 = i1
      let i2 = i1 - d
      while (i1 > off1 && i2 > off2 && ha1[i1 - 1] === ha2[i2 - 1]) {
        i1--
        i2--
      }
      if (prev1 - i1 > env.snakeCnt) {
        gotSnake = true
      }
      kvdb[d + base] = i1
      if (!odd && fmin <= d && d <= fmax && i1 <= kf(d)) {
        return { i1, i2, minLo: true, minHi: true }
      }
    }
    if (needMin) {
      continue
    }
    if (gotSnake && ec > env.heurMin) {
      let best = 0
      let found = null
      for (let d = fmax; d >= fmin; d -= 2) {
        const dd = d > fmid ? d - fmid : fmid - d
        const i1 = kf(d)
        const i2 = i1 - d
        const v = i1 - off1 + (i2 - off2) - dd
        if (
          v > XDL_K_HEUR * ec &&
          v > best &&
          off1 + env.snakeCnt <= i1 &&
          i1 < lim1 &&
          off2 + env.snakeCnt <= i2 &&
          i2 < lim2
        ) {
          for (let k = 1; ha1[i1 - k] === ha2[i2 - k]; k++) {
            if (k === env.snakeCnt) {
              best = v
              found = { i1, i2 }
              break
            }
          }
        }
      }
      if (best > 0) {
        return { ...found, minLo: true, minHi: false }
      }
      for (let d = bmax; d >= bmin; d -= 2) {
        const dd = d > bmid ? d - bmid : bmid - d
        const i1 = kb(d)
        const i2 = i1 - d
        const v = lim1 - i1 + (lim2 - i2) - dd
        if (
          v > XDL_K_HEUR * ec &&
          v > best &&
          off1 < i1 &&
          i1 <= lim1 - env.snakeCnt &&
          off2 < i2 &&
          i2 <= lim2 - env.snakeCnt
        ) {
          for (let k = 0; ha1[i1 + k] === ha2[i2 + k]; k++) {
            if (k === env.snakeCnt - 1) {
              best = v
              found = { i1, i2 }
              break
            }
          }
        }
      }
      if (best > 0) {
        return { ...found, minLo: false, minHi: true }
      }
    }
    if (ec >= env.mxcost) {
      let fbest = -1
      let fbest1 = -1
      for (let d = fmax; d >= fmin; d -= 2) {
        let i1 = Math.min(kf(d), lim1)
        let i2 = i1 - d
        if (lim2 < i2) {
          i1 = lim2 + d
          i2 = lim2
        }
        if (fbest < i1 + i2) {
          fbest = i1 + i2
          fbest1 = i1
        }
      }
      let bbest = LINE_MAX
      let bbest1 = LINE_MAX
      for (let d = bmax; d >= bmin; d -= 2) {
        let i1 = Math.max(off1, kb(d))
        let i2 = i1 - d
        if (i2 < off2) {
          i1 = off2 + d
          i2 = off2
        }
        if (i1 + i2 < bbest) {
          bbest = i1 + i2
          bbest1 = i1
        }
      }
      return lim1 + lim2 - bbest < fbest - (off1 + off2)
        ? { i1: fbest1, i2: fbest - fbest1, minLo: true, minHi: false }
        : { i1: bbest1, i2: bbest - bbest1, minLo: false, minHi: true }
    }
  }
}

/** Marks the changed lines of both sides between the given bounds (indices into `ha`). */
function recsCmp(s1, off1, lim1, s2, off2, lim2, kvdf, kvdb, base, needMin, env) {
  // Iterative over the second half: deep recursion on long files would overflow the stack.
  for (;;) {
    while (off1 < lim1 && off2 < lim2 && s1.ha[off1] === s2.ha[off2]) {
      off1++
      off2++
    }
    while (off1 < lim1 && off2 < lim2 && s1.ha[lim1 - 1] === s2.ha[lim2 - 1]) {
      lim1--
      lim2--
    }
    if (off1 === lim1) {
      for (; off2 < lim2; off2++) {
        setChanged(s2, s2.rindex[off2], 1)
      }
      return
    }
    if (off2 === lim2) {
      for (; off1 < lim1; off1++) {
        setChanged(s1, s1.rindex[off1], 1)
      }
      return
    }
    const spl = split(s1.ha, off1, lim1, s2.ha, off2, lim2, kvdf, kvdb, base, needMin, env)
    recsCmp(s1, off1, spl.i1, s2, off2, spl.i2, kvdf, kvdb, base, spl.minLo, env)
    off1 = spl.i1
    off2 = spl.i2
    needMin = spl.minHi
  }
}

// --- Change compaction with the indent heuristic (xdiffi.c), so blocks slide where git puts them ---

const MAX_INDENT = 200
const MAX_BLANKS = 20
const START_OF_FILE_PENALTY = 1
const END_OF_FILE_PENALTY = 21
const TOTAL_BLANK_WEIGHT = -30
const POST_BLANK_WEIGHT = 6
const RELATIVE_INDENT_PENALTY = -4
const RELATIVE_INDENT_WITH_BLANK_PENALTY = 10
const RELATIVE_OUTDENT_PENALTY = 24
const RELATIVE_OUTDENT_WITH_BLANK_PENALTY = 17
const RELATIVE_DEDENT_PENALTY = 23
const RELATIVE_DEDENT_WITH_BLANK_PENALTY = 17
const INDENT_WEIGHT = 60
const INDENT_HEURISTIC_MAX_SLIDING = 100

/** A line's indent (a tab to the next multiple of 8), or -1 for a blank line. */
function indentOf(line) {
  let indent = 0
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === ' ') {
      indent += 1
    } else if (c === '\t') {
      indent += 8 - (indent % 8)
    } else if (c !== '\v' && c !== '\f' && c !== '\r') {
      return indent
    }
    if (indent >= MAX_INDENT) {
      return MAX_INDENT
    }
  }
  return -1
}

function measureSplit(lines, indents, split) {
  const m = { endOfFile: false, indent: -1, preBlank: 0, preIndent: -1, postBlank: 0, postIndent: -1 }
  if (split >= lines.length) {
    m.endOfFile = true
  } else {
    m.indent = indents[split]
  }
  for (let i = split - 1; i >= 0; i--) {
    m.preIndent = indents[i]
    if (m.preIndent !== -1) {
      break
    }
    m.preBlank += 1
    if (m.preBlank === MAX_BLANKS) {
      m.preIndent = 0
      break
    }
  }
  for (let i = split + 1; i < lines.length; i++) {
    m.postIndent = indents[i]
    if (m.postIndent !== -1) {
      break
    }
    m.postBlank += 1
    if (m.postBlank === MAX_BLANKS) {
      m.postIndent = 0
      break
    }
  }
  return m
}

function scoreAddSplit(m, s) {
  if (m.preIndent === -1 && m.preBlank === 0) {
    s.penalty += START_OF_FILE_PENALTY
  }
  if (m.endOfFile) {
    s.penalty += END_OF_FILE_PENALTY
  }
  const postBlank = m.indent === -1 ? 1 + m.postBlank : 0
  const totalBlank = m.preBlank + postBlank
  s.penalty += TOTAL_BLANK_WEIGHT * totalBlank
  s.penalty += POST_BLANK_WEIGHT * postBlank
  const indent = m.indent !== -1 ? m.indent : m.postIndent
  const anyBlanks = totalBlank !== 0
  s.effectiveIndent += indent
  if (indent === -1 || m.preIndent === -1 || indent === m.preIndent) {
    // No adjustment.
  } else if (indent > m.preIndent) {
    s.penalty += anyBlanks ? RELATIVE_INDENT_WITH_BLANK_PENALTY : RELATIVE_INDENT_PENALTY
  } else if (m.postIndent !== -1 && m.postIndent > indent) {
    s.penalty += anyBlanks ? RELATIVE_OUTDENT_WITH_BLANK_PENALTY : RELATIVE_OUTDENT_PENALTY
  } else {
    s.penalty += anyBlanks ? RELATIVE_DEDENT_WITH_BLANK_PENALTY : RELATIVE_DEDENT_PENALTY
  }
}

function scoreCmp(a, b) {
  const indents = Math.sign(a.effectiveIndent - b.effectiveIndent)
  return INDENT_WEIGHT * indents + (a.penalty - b.penalty)
}

/** Slides each group of changed lines in `xdf` as git does, keeping `xdfo` (the other side) in step. */
function changeCompact(xdf, xdfo, lines) {
  const indents = lines.map(indentOf)
  const g = { start: 0, end: 0 }
  const go = { start: 0, end: 0 }
  const init = (side, group) => {
    group.start = group.end = 0
    while (changed(side, group.end)) {
      group.end++
    }
  }
  const next = (side, group) => {
    if (group.end === side.nrec) {
      return false
    }
    group.start = group.end + 1
    for (group.end = group.start; changed(side, group.end); group.end++);
    return true
  }
  const previous = (side, group) => {
    if (group.start === 0) {
      return false
    }
    group.end = group.start - 1
    for (group.start = group.end; changed(side, group.start - 1); group.start--);
    return true
  }
  const slideDown = (side, group) => {
    if (group.end < side.nrec && side.ids[group.start] === side.ids[group.end]) {
      setChanged(side, group.start++, 0)
      setChanged(side, group.end++, 1)
      while (changed(side, group.end)) {
        group.end++
      }
      return true
    }
    return false
  }
  const slideUp = (side, group) => {
    if (group.start > 0 && side.ids[group.start - 1] === side.ids[group.end - 1]) {
      setChanged(side, --group.start, 1)
      setChanged(side, --group.end, 0)
      while (changed(side, group.start - 1)) {
        group.start--
      }
      return true
    }
    return false
  }

  init(xdf, g)
  init(xdfo, go)
  for (;;) {
    if (g.end !== g.start) {
      let groupsize
      let earliestEnd
      let endMatchingOther
      do {
        groupsize = g.end - g.start
        endMatchingOther = -1
        while (slideUp(xdf, g)) {
          previous(xdfo, go)
        }
        earliestEnd = g.end
        if (go.end > go.start) {
          endMatchingOther = g.end
        }
        while (slideDown(xdf, g)) {
          next(xdfo, go)
          if (go.end > go.start) {
            endMatchingOther = g.end
          }
        }
      } while (groupsize !== g.end - g.start)

      if (g.end === earliestEnd) {
        // No shifting was possible.
      } else if (endMatchingOther !== -1) {
        while (go.end === go.start) {
          slideUp(xdf, g)
          previous(xdfo, go)
        }
      } else {
        let shift = earliestEnd
        if (g.end - groupsize - 1 > shift) {
          shift = g.end - groupsize - 1
        }
        if (g.end - INDENT_HEURISTIC_MAX_SLIDING > shift) {
          shift = g.end - INDENT_HEURISTIC_MAX_SLIDING
        }
        let bestShift = -1
        let bestScore = null
        for (; shift <= g.end; shift++) {
          const score = { effectiveIndent: 0, penalty: 0 }
          scoreAddSplit(measureSplit(lines, indents, shift), score)
          scoreAddSplit(measureSplit(lines, indents, shift - groupsize), score)
          if (bestShift === -1 || scoreCmp(score, bestScore) <= 0) {
            bestScore = score
            bestShift = shift
          }
        }
        while (g.end > bestShift) {
          slideUp(xdf, g)
          previous(xdfo, go)
        }
      }
    }
    if (!next(xdf, g)) {
      break
    }
    next(xdfo, go)
  }
}

/**
 * A block where the buffer differs from the committed text, in 1-based lines. As in a unified
 * diff, a side with no lines names the line before the gap: `newStart` 4 with `newLines` 0 means
 * lines were removed between lines 4 and 5 of the buffer (0: before line 1).
 * @typedef {{ kind: 'added' | 'modified' | 'deleted', oldStart: number, oldLines: number, newStart: number, newLines: number }} ChangeBlock
 */

/**
 * The change blocks from `oldText` (the committed text) to `newText` (the buffer): the lines
 * `git diff` marks as removed and added between them, grouped as its `-U0` hunks.
 * @param {string | string[]} oldText the text, or its lines (`splitLines`)
 * @param {string | string[]} newText
 * @returns {ChangeBlock[]}
 */
export function diffLines(oldText, newText) {
  const oldLines = Array.isArray(oldText) ? oldText : splitLines(oldText)
  const newLines = Array.isArray(newText) ? newText : splitLines(newText)
  // Equivalence classes, with how often each occurs on each side.
  const classes = new Map()
  const count1 = []
  const count2 = []
  const classOf = (line, counts) => {
    let id = classes.get(line)
    if (id === undefined) {
      id = classes.size
      classes.set(line, id)
      count1.push(0)
      count2.push(0)
    }
    counts[id]++
    return id
  }
  const s1 = sideOf(oldLines.map((line) => classOf(line, count1)))
  const s2 = sideOf(newLines.map((line) => classOf(line, count2)))

  // xdl_trim_ends: the common start and end are not compared.
  let start = 0
  const lim = Math.min(s1.nrec, s2.nrec)
  while (start < lim && s1.ids[start] === s2.ids[start]) {
    start++
  }
  let end = 0
  while (end < lim - start && s1.ids[s1.nrec - 1 - end] === s2.ids[s2.nrec - 1 - end]) {
    end++
  }
  const dend1 = s1.nrec - end - 1
  const dend2 = s2.nrec - end - 1

  // xdl_cleanup_records: lines with no match on the other side are changed outright, and lines
  // matching too often are dropped when they sit among unmatched ones.
  const cleanup = (side, dend, otherCounts) => {
    const dis = new Uint8Array(side.nrec + 1)
    const mlim = Math.min(bogosqrt(side.nrec), XDL_MAX_EQLIMIT)
    for (let i = start; i <= dend; i++) {
      const nm = otherCounts[side.ids[i]]
      dis[i] = nm === 0 ? 0 : nm >= mlim ? 2 : 1
    }
    for (let i = start; i <= dend; i++) {
      if (dis[i] === 1 || (dis[i] === 2 && !cleanMmatch(dis, i, start, dend))) {
        side.rindex.push(i)
        side.ha.push(side.ids[i])
      } else {
        setChanged(side, i, 1)
      }
    }
  }
  cleanup(s1, dend1, count2)
  cleanup(s2, dend2, count1)

  const ndiags = s1.ha.length + s2.ha.length + 3
  const kvdf = new Array(2 * ndiags + 2).fill(0)
  const kvdb = new Array(2 * ndiags + 2).fill(0)
  const env = {
    mxcost: Math.max(bogosqrt(ndiags), XDL_MAX_COST_MIN),
    snakeCnt: XDL_SNAKE_CNT,
    heurMin: XDL_HEUR_MIN_COST
  }
  recsCmp(s1, 0, s1.ha.length, s2, 0, s2.ha.length, kvdf, kvdb, s2.ha.length + 1, false, env)

  changeCompact(s1, s2, oldLines)
  changeCompact(s2, s1, newLines)

  // xdl_build_script, in order.
  const blocks = []
  let i1 = 0
  let i2 = 0
  while (i1 < s1.nrec || i2 < s2.nrec) {
    if (changed(s1, i1) || changed(s2, i2)) {
      const from1 = i1
      const from2 = i2
      while (changed(s1, i1)) {
        i1++
      }
      while (changed(s2, i2)) {
        i2++
      }
      const oldCount = i1 - from1
      const newCount = i2 - from2
      blocks.push({
        kind: oldCount === 0 ? 'added' : newCount === 0 ? 'deleted' : 'modified',
        oldStart: from1 + (oldCount === 0 ? 0 : 1),
        oldLines: oldCount,
        newStart: from2 + (newCount === 0 ? 0 : 1),
        newLines: newCount
      })
    } else {
      i1++
      i2++
    }
  }
  return blocks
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
