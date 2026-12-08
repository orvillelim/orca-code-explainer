import assert from 'node:assert/strict'
import test from 'node:test'
import { blockAt, blockLines, blocksTouching, diffLines, splitLines } from '../src/shared/line-diff.mjs'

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

test('CRLF, a BOM and a missing final newline do not count as changes', () => {
  assert.deepEqual(diffLines('﻿a\r\nb\r\n', 'a\nb'), [])
  assert.deepEqual(splitLines('a\nb\n'), ['a', 'b'])
  assert.deepEqual(splitLines(''), [])
})

test('an added function after a repeated closing brace is marked as the new function', () => {
  const before = lines('function a() {', '}', '')
  const after = lines('function a() {', '}', '', 'function b() {', '}', '')
  assert.deepEqual(diffLines(before, after), [
    { kind: 'added', oldStart: 3, oldLines: 0, newStart: 4, newLines: 3 }
  ])
})

test('a large rewrite still finishes, as one block past the edit limit', () => {
  const before = Array.from({ length: 3000 }, (_, i) => `old ${i}`).join('\n')
  const after = Array.from({ length: 3000 }, (_, i) => `new ${i}`).join('\n')
  const started = Date.now()
  const blocks = diffLines(before, after)
  assert.ok(Date.now() - started < 2000)
  assert.deepEqual(blocks, [{ kind: 'modified', oldStart: 1, oldLines: 3000, newStart: 1, newLines: 3000 }])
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
