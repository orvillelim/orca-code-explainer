import assert from 'node:assert/strict'
import test from 'node:test'
import { baseNote, changeLabel, lastSelectedLine, stepBlock } from '../src/editor/change-view.ts'
import { selectionLabel } from '../src/panel/panel-view.ts'
import { diffLines } from '../src/shared/line-diff.mjs'

test('the control reads "Change n of m", or the count when the cursor is in no block', () => {
  assert.equal(changeLabel(0, 4), 'Change 1 of 4')
  assert.equal(changeLabel(3, 4), 'Change 4 of 4')
  assert.equal(changeLabel(-1, 4), '4 changes')
  assert.equal(changeLabel(-1, 1), '1 change')
  // No changes: no control.
  assert.equal(changeLabel(-1, 0), '')
})

test('next and previous move between blocks and wrap around', () => {
  const blocks = diffLines(
    'a\nb\nc\nd\ne\nf\ng\nh\n',
    'a\nB\nc\nd\nE\nf\ng\nH\n'
  )
  assert.equal(blocks.length, 3)
  // From the top, next is the first block; from inside one, the next after it.
  assert.equal(stepBlock(blocks, 1, 1), 0)
  assert.equal(stepBlock(blocks, 2, 1), 1)
  assert.equal(stepBlock(blocks, 5, 1), 2)
  assert.equal(stepBlock(blocks, 8, 1), 0)
  assert.equal(stepBlock(blocks, 8, -1), 1)
  assert.equal(stepBlock(blocks, 5, -1), 0)
  assert.equal(stepBlock(blocks, 2, -1), 2)
  assert.equal(stepBlock([], 1, 1), -1)
})

test('only not-git and unavailable files show a note; the others show marks or nothing', () => {
  assert.equal(baseNote({ status: 'not-git', text: '', head: null, reason: 'x' }), 'No change marks: this folder is not a Git repository.')
  assert.equal(
    baseNote({ status: 'unavailable', text: '', head: null, reason: 'Git is not installed or not on PATH.' }),
    'No change marks: Git is not installed or not on PATH.'
  )
  for (const status of ['tracked', 'renamed', 'added', 'untracked', 'no-commits']) {
    assert.equal(baseNote({ status, text: '', head: null }), null, status)
  }
})

test('a whole-line selection does not count the line it ends on', () => {
  assert.equal(lastSelectedLine({ startLineNumber: 3, endLineNumber: 6, endColumn: 1 }), 5)
  assert.equal(lastSelectedLine({ startLineNumber: 3, endLineNumber: 6, endColumn: 4 }), 6)
  assert.equal(lastSelectedLine({ startLineNumber: 3, endLineNumber: 3, endColumn: 1 }), 3)
})

test('the tab labels a change explanation with (change)', () => {
  assert.equal(selectionLabel({ relativePath: 'src/app.ts', startLine: 12, endLine: 20, change: true }), 'src/app.ts:12–20 (change)')
  assert.equal(selectionLabel({ relativePath: 'src/app.ts', startLine: 4, endLine: 4 }), 'src/app.ts:4')
})
