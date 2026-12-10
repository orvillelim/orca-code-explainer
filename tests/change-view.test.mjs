import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import {
  baseNote,
  capBlocks,
  changeLabel,
  debounced,
  fitExplainInput,
  lastSelectedLine,
  rateLimit,
  REQUEST_MAX_BYTES,
  stepBlock,
  unlocatedBase
} from '../src/editor/change-highlight/change-view.ts'
import { selectionLabel } from '../src/panel/panel-view.ts'
import { MAX_CHANGE_BLOCKS } from '../src/shared/constants.mjs'
import { diffLines } from '../src/shared/change-highlight/line-diff.mjs'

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

test('only not-git, unavailable (and ignored, below) files show a note; the others show marks or nothing', () => {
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

const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length

/** What the editor sends for a whole new file explained as a change, the chip on. */
function newFileInput(text) {
  const lines = text.split('\n').length
  return {
    mode: 'overview',
    requestId: 'r1',
    selection: {
      workspaceId: 'w1', relativePath: 'big.ts', languageId: 'typescript',
      startLine: 1, startColumn: 1, endLine: lines, endColumn: 1,
      // captureSelection's own caps: 48 KiB of selection, 12 KiB around it.
      text: text.slice(0, 48 * 1024), surrounding: text.slice(0, 12 * 1024), surroundingStartLine: 1,
      trimmed: text.length > 48 * 1024,
      change: {
        baseHash: 'h',
        blocks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines, newText: text }]
      }
    }
  }
}

test('a large new file explained as a change fits the 64 KiB request, marked as cut', () => {
  const text = Array.from({ length: 6000 }, (_, i) => `export const value${i} = "${i}" // line ${i}`).join('\n')
  const input = newFileInput(text)
  assert.ok(bytes(input) > 64 * 1024)
  const fitted = fitExplainInput(input)
  assert.ok(bytes(fitted) <= REQUEST_MAX_BYTES, `${bytes(fitted)} bytes`)
  const [block] = fitted.selection.change.blocks
  assert.equal(block.trimmed, true)
  assert.equal(fitted.selection.trimmed, true)
  // Cut at line ends, from the start, so what is sent is whole lines of the file.
  assert.ok(text.startsWith(`${block.newText}\n`))
  assert.ok(text.startsWith(`${fitted.selection.text}\n`))
  // The line numbers and the block's shape are untouched; the input object is not changed.
  assert.deepEqual({ ...block, newText: '', trimmed: undefined }, { oldStart: 0, oldLines: 0, newStart: 1, newLines: 6000, newText: '', trimmed: undefined })
  assert.equal(input.selection.change.blocks[0].newText, text)
  assert.equal(input.selection.change.blocks[0].trimmed, undefined)
})

test('multi-byte text, emoji and JSON escapes still fit, without half an emoji', () => {
  const text = Array.from({ length: 4000 }, (_, i) => `"é\\${i}" 😀 中文\t`).join('\n')
  const fitted = fitExplainInput(newFileInput(text))
  assert.ok(bytes(fitted) <= REQUEST_MAX_BYTES, `${bytes(fitted)} bytes`)
  for (const part of [fitted.selection.text, fitted.selection.surrounding, fitted.selection.change.blocks[0].newText]) {
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(part), 'no lone high surrogate')
  }
})

test('a request that fits is sent as it is, and a plain explain is cut the same way', () => {
  const small = newFileInput('const a = 1\nconst b = 2')
  assert.equal(fitExplainInput(small), small)
  // 48 KiB of three-byte characters is 144 KiB of JSON: even without a change it must be cut.
  const plain = newFileInput('中'.repeat(48 * 1024))
  delete plain.selection.change
  const fitted = fitExplainInput(plain)
  assert.ok(bytes(fitted) <= REQUEST_MAX_BYTES)
  assert.equal(fitted.selection.trimmed, true)
  assert.equal(fitted.selection.change, undefined)
})

test('a selection over more than 50 changes sends the first 50 and counts the rest', () => {
  const touched = Array.from({ length: 63 }, (_, i) => i)
  assert.deepEqual(capBlocks(touched), { blocks: touched.slice(0, MAX_CHANGE_BLOCKS), omitted: 13 })
  assert.deepEqual(capBlocks([1, 2]), { blocks: [1, 2], omitted: 0 })
})

test('an ignored file has a note and no marks', () => {
  assert.equal(
    baseNote({ status: 'ignored', text: '', head: 'abc', reason: 'Git ignores this file (.gitignore), so it has no last commit to compare with.' }),
    'No change marks: Git ignores this file (.gitignore), so it has no last commit to compare with.'
  )
})

test('focus and visibilitychange together read the committed text once', (t) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  let reads = 0
  const refresh = debounced(() => reads++, 250)
  // Coming back to the tab: visibilitychange, then focus, a moment apart.
  refresh()
  mock.timers.tick(10)
  refresh()
  mock.timers.tick(249)
  assert.equal(reads, 0)
  mock.timers.tick(1)
  assert.equal(reads, 1)
  refresh()
  mock.timers.tick(250)
  assert.equal(reads, 2)
})

test('an unknown file is searched for at most once per interval', () => {
  let now = 1000
  const mayLocate = rateLimit(10_000, () => now)
  assert.equal(mayLocate(), true)
  now += 500
  assert.equal(mayLocate(), false)
  now += 9_499
  assert.equal(mayLocate(), false)
  now += 1
  assert.equal(mayLocate(), true)
})

test('a file the worker could not find gets a note once locate answered, not silence', () => {
  assert.equal(unlocatedBase(false), null)
  const base = unlocatedBase(true)
  assert.match(baseNote(base), /^No change marks: Code Explainer couldn't find this file in your projects/)
})
