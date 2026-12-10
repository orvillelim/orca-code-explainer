import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { blockAt, blockLines, blocksTouching, diffLines, modelLines, splitLines } from '../src/shared/change-highlight/line-diff.mjs'
import { generatedCases } from './diff-cases.mjs'

const lines = (...items) => items.join('\n') + '\n'

test('an unchanged file has no blocks', () => {
  assert.deepEqual(diffLines(lines('a', 'b', 'c'), lines('a', 'b', 'c')), [])
  assert.deepEqual(diffLines('', ''), [])
})

test('added, modified and deleted lines are told apart, with unified-diff line numbers', () => {
  assert.deepEqual(diffLines(lines('a', 'b', 'c'), lines('a', 'X', 'c')), [
    { kind: 'modified', oldStart: 2, oldLines: 1, newStart: 2, newLines: 1 }
  ])
  // An empty side names the line before the gap.
  assert.deepEqual(diffLines(lines('a', 'b', 'c'), lines('a', 'b', 'new', 'c')), [
    { kind: 'added', oldStart: 2, oldLines: 0, newStart: 3, newLines: 1 }
  ])
  assert.deepEqual(diffLines(lines('a', 'b', 'c'), lines('a', 'c')), [
    { kind: 'deleted', oldStart: 2, oldLines: 1, newStart: 1, newLines: 0 }
  ])
  assert.deepEqual(diffLines(lines('a', 'b', 'c'), lines('b', 'c')), [
    { kind: 'deleted', oldStart: 1, oldLines: 1, newStart: 0, newLines: 0 }
  ])
})

test('a file new since the last commit is all added; an emptied one all deleted', () => {
  assert.deepEqual(diffLines('', lines('a', 'b')), [
    { kind: 'added', oldStart: 0, oldLines: 0, newStart: 1, newLines: 2 }
  ])
  assert.deepEqual(diffLines(lines('a', 'b'), ''), [
    { kind: 'deleted', oldStart: 1, oldLines: 2, newStart: 0, newLines: 0 }
  ])
})

test('several separate blocks keep their order and line numbers', () => {
  const before = lines('one', 'two', 'three', 'four', 'five', 'six', 'seven')
  const after = lines('one', 'TWO', 'three', 'four', 'inserted', 'five', 'seven')
  assert.deepEqual(diffLines(before, after), [
    { kind: 'modified', oldStart: 2, oldLines: 1, newStart: 2, newLines: 1 },
    { kind: 'added', oldStart: 4, oldLines: 0, newStart: 5, newLines: 1 },
    { kind: 'deleted', oldStart: 6, oldLines: 1, newStart: 6, newLines: 0 }
  ])
})

test('CRLF and a BOM do not count as changes; a final newline does, as in Orca\'s diff', () => {
  assert.deepEqual(diffLines('﻿a\r\nb\r\n', 'a\nb\n'), [])
  // Orca's diff view shows the empty last line a final newline makes as removed (or added).
  assert.deepEqual(diffLines('a\nb\n', 'a\nb'), [
    { kind: 'deleted', oldStart: 3, oldLines: 1, newStart: 2, newLines: 0 }
  ])
  assert.deepEqual(diffLines('a\nb', 'a\nb\n'), [
    { kind: 'added', oldStart: 2, oldLines: 0, newStart: 3, newLines: 1 }
  ])
  assert.deepEqual(splitLines('a\nb\n'), ['a', 'b'])
  assert.deepEqual(splitLines(''), [])
  assert.deepEqual(modelLines('﻿a\r\nb\rc\n'), ['a', 'b', 'c', ''])
})

test('changes of indentation or trailing spaces alone are not marked (Orca hides them by default)', () => {
  assert.deepEqual(diffLines(lines('if x:', '  y'), lines('if x:', '    y ')), [])
  assert.deepEqual(diffLines(lines('if x:', '  y'), lines('if x:', '  z')), [
    { kind: 'modified', oldStart: 2, oldLines: 1, newStart: 2, newLines: 1 }
  ])
})

test('an added function after a repeated closing brace is placed where Orca\'s diff places it', () => {
  const before = lines('function a() {', '}', '')
  const after = lines('function a() {', '}', '', 'function b() {', '}', '')
  // Orca 1.4.295's diff view (Monaco's default algorithm) marks lines 2–4, not git's 4–6.
  assert.deepEqual(diffLines(before, after), [
    { kind: 'added', oldStart: 1, oldLines: 0, newStart: 2, newLines: 3 }
  ])
})

test('a full rewrite is one block, found quickly', () => {
  const before = Array.from({ length: 3000 }, (_, i) => `old ${i}`).join('\n')
  const after = Array.from({ length: 3000 }, (_, i) => `new ${i}`).join('\n')
  const started = Date.now()
  const blocks = diffLines(before, after)
  assert.ok(Date.now() - started < 2000)
  assert.deepEqual(blocks, [{ kind: 'modified', oldStart: 1, oldLines: 3000, newStart: 1, newLines: 3000 }])
})

test('many scattered edits keep their own blocks instead of one whole-file block', () => {
  // 20,000 lines with every 13th changed: 1,539 edits, past the old 1,000-edit limit.
  const before = Array.from({ length: 20_000 }, (_, i) => `line ${i}`)
  const after = before.map((line, i) => (i % 13 === 0 ? `${line} changed` : line))
  const started = Date.now()
  const blocks = diffLines(before, after)
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`)
  assert.equal(blocks.length, Math.ceil(20_000 / 13))
  assert.ok(blocks.every((block) => block.kind === 'modified' && block.oldLines === 1 && block.newLines === 1))
  assert.deepEqual(blocks[1], { kind: 'modified', oldStart: 14, oldLines: 1, newStart: 14, newLines: 1 })
})

test('an addition after an unchanged brace or blank line is one block, as git and Orca show it (833dcf3)', async () => {
  const fixture = (name) => readFile(new URL(`./fixtures/diff/833dcf3-protocol.${name}.txt`, import.meta.url), 'utf8')
  const [before, after] = await Promise.all([fixture('before'), fixture('after')])
  // `git diff -U0 833dcf3^ 833dcf3 -- src/protocol.ts`: -36,0 +37,40 / -46,2 +86,2 / -89,0 +130,2 / -118,0 +161,2
  assert.deepEqual(diffLines(before, after), [
    { kind: 'added', oldStart: 36, oldLines: 0, newStart: 37, newLines: 40 },
    { kind: 'modified', oldStart: 46, oldLines: 2, newStart: 86, newLines: 2 },
    { kind: 'added', oldStart: 89, oldLines: 0, newStart: 130, newLines: 2 },
    { kind: 'added', oldStart: 118, oldLines: 0, newStart: 161, newLines: 2 }
  ])
})

test('blocks match Orca\'s own diff view on 120 generated edits (recorded from Orca 1.4.295)', async () => {
  const recorded = JSON.parse(await readFile(new URL('./fixtures/diff/orca-1.4.295.json', import.meta.url), 'utf8'))
  const cases = generatedCases()
  assert.equal(recorded.expected.length, cases.length)
  cases.forEach(([before, after], index) => {
    // Orca's [start, endExclusive] pairs, as blocks: an empty side names the line before it.
    const expected = recorded.expected[index].map(([oldFrom, oldTo, newFrom, newTo]) => {
      const [oldLines, newLines] = [oldTo - oldFrom, newTo - newFrom]
      return {
        kind: oldLines === 0 ? 'added' : newLines === 0 ? 'deleted' : 'modified',
        oldStart: oldLines === 0 ? oldFrom - 1 : oldFrom,
        oldLines,
        newStart: newLines === 0 ? newFrom - 1 : newFrom,
        newLines
      }
    })
    assert.deepEqual(diffLines(before, after), expected, `case ${index}:\n${before}---\n${after}`)
  })
})

test('blocks the cursor or a selection touches', () => {
  const blocks = diffLines(
    lines('a', 'b', 'c', 'd', 'e', 'f'),
    lines('a', 'B', 'c', 'd', 'f', 'g')
  )
  // modified line 2; deleted "e" after line 4; added "g" at line 6
  assert.deepEqual(blocks.map((block) => block.kind), ['modified', 'deleted', 'added'])
  assert.deepEqual(blockLines(blocks[0]), [2, 2])
  // A deletion's mark sits on the line before the gap.
  assert.deepEqual(blockLines(blocks[1]), [4, 4])
  assert.equal(blockAt(blocks, 2), 0)
  assert.equal(blockAt(blocks, 3), -1)
  assert.equal(blockAt(blocks, 4), 1)
  assert.equal(blockAt(blocks, 6), 2)
  assert.deepEqual(blocksTouching(blocks, 1, 1), [])
  assert.deepEqual(blocksTouching(blocks, 2, 3), [blocks[0]])
  // The gap after line 4 touches a selection of line 4 or of line 5.
  assert.deepEqual(blocksTouching(blocks, 5, 5), [blocks[1]])
  assert.deepEqual(blocksTouching(blocks, 1, 6), blocks)
})
