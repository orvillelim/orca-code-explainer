import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

test('an addition after an unchanged brace or blank line is one block, as git shows it (833dcf3)', async () => {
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

test('blocks match git diff on generated edits of code-like files', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'code-explainer-diff-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  // A small PRNG, so a failure names a case that can be run again.
  let seed = 20261208
  const random = (n) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
    return (seed >>> 8) % n
  }
  // Few distinct lines, so braces, blanks and repeats make the alignment ambiguous.
  const vocabulary = ['}', '', '  return x', 'function f() {', '  if (x) {', '  }', '// note', 'const a = 1', '    y++', 'export {}']
  const file = (length) => Array.from({ length }, () => vocabulary[random(vocabulary.length)])
  const options = { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }
  for (let round = 0; round < 120; round++) {
    const before = file(5 + random(60))
    const after = [...before]
    for (let edits = 1 + random(6); edits > 0; edits--) {
      const at = random(after.length + 1)
      const kind = random(3)
      if (kind === 0) after.splice(at, 0, ...file(1 + random(5)))
      else if (kind === 1) after.splice(at, 1 + random(4))
      else after.splice(at, 1 + random(3), ...file(1 + random(3)))
    }
    const [a, b] = [before.join('\n') + '\n', after.join('\n') + '\n']
    await writeFile(join(dir, 'a'), a)
    await writeFile(join(dir, 'b'), b)
    const diff = spawnSync('git', ['diff', '--no-index', '--no-color', '-U3', '--', 'a', 'b'], { cwd: dir, ...options }).stdout.toString()
    assert.deepEqual(diffLines(a, b), gitBlocks(diff), `round ${round}:\n${a}---\n${b}`)
  }
})

/** The change blocks in a `git diff` (each run of removed and added lines between context lines). */
function gitBlocks(diff) {
  const blocks = []
  let oldLine = 0
  let newLine = 0
  let current = null
  const close = () => {
    if (current) {
      const { oldLines, newLines } = current
      blocks.push({
        kind: oldLines === 0 ? 'added' : newLines === 0 ? 'deleted' : 'modified',
        oldStart: oldLines === 0 ? current.oldStart - 1 : current.oldStart,
        oldLines,
        newStart: newLines === 0 ? current.newStart - 1 : current.newStart,
        newLines
      })
      current = null
    }
  }
  let inHunk = false
  for (const line of diff.split('\n')) {
    const header = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (header) {
      close()
      inHunk = true
      // A side with no lines names the line before it; context lines move both on.
      oldLine = Number(header[1]) || 0
      newLine = Number(header[2]) || 0
      if (/^@@ -\d+,0 /.test(line)) oldLine++
      if (/ \+\d+,0 @@/.test(line)) newLine++
      continue
    }
    if (!inHunk || line.startsWith('\\')) continue
    if (line.startsWith('-') || line.startsWith('+')) {
      current ??= { oldStart: oldLine, newStart: newLine, oldLines: 0, newLines: 0 }
      if (line.startsWith('-')) {
        current.oldLines++
        oldLine++
      } else {
        current.newLines++
        newLine++
      }
    } else if (line.startsWith(' ')) {
      close()
      oldLine++
      newLine++
    }
  }
  close()
  return blocks
}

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
