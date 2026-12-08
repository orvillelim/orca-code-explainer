import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import activate, { deactivate } from '../worker/main.mjs'
import { formatChangeRequest, withOldLines } from '../worker/project-context.mjs'
import { EXPLAIN_MODES } from '../src/explain-modes.mjs'
import { diffLines } from '../src/shared/line-diff.mjs'

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    stdio: 'pipe'
  }).toString()

const BEFORE = 'def total(items):\n    return sum(items)\n\n\ndef unused():\n    pass\n'
const AFTER = 'def total(items):\n    return sum(i.price for i in items)\n\n\n'

/** A repository with `app.py` committed as BEFORE and edited to AFTER, plus a remote workspace. */
async function repo(t) {
  const root = await mkdtemp(join(tmpdir(), 'code-explainer-change-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  git(root, 'init', '-q', '-b', 'main')
  await writeFile(join(root, 'app.py'), BEFORE)
  git(root, 'add', 'app.py')
  git(root, 'commit', '-q', '-m', 'one')
  await writeFile(join(root, 'app.py'), AFTER)
  return root
}

function mountWorker(t, workspaces) {
  const handlers = new Map()
  const posts = []
  activate(
    {
      events: { on: () => undefined },
      storage: { get: async () => null, set: async () => undefined },
      // Never answers the model settings, so no test starts a real agent.
      settings: { get: (key) => (key === 'provider' ? Promise.resolve('claude') : new Promise(() => undefined)) },
      panels: {
        handle: (name, handler) => handlers.set(name, handler),
        post: (event, payload) => posts.push([event, payload])
      },
      commands: { register: () => undefined },
      host: {
        call: async (method) => {
          if (method === 'workspace.list') return { workspaces }
          if (method === 'workspace.readContext') return null
          throw new Error(`Unexpected host call: ${method}`)
        }
      },
      log: () => undefined
    },
    { revealer: { reveal: async () => ({ revealed: true, pluginKey: 'local.code-explainer' }) } }
  )
  t.after(() => deactivate())
  return { request: (name, input) => handlers.get(name)(input), posts }
}

test('fileBase returns the committed text of an edited file', async (t) => {
  const root = await repo(t)
  const { request } = mountWorker(t, [{ id: 'w1', name: 'app', branch: 'main', path: root, hostId: 'local' }])
  const base = await request('fileBase', { workspaceId: 'w1', relativePath: 'app.py' })
  assert.equal(base.status, 'tracked')
  assert.equal(base.text, BEFORE)
})

test('fileBase refuses bad input, secrets and paths leaving the project with invalid_params', async (t) => {
  const root = await repo(t)
  const { request } = mountWorker(t, [{ id: 'w1', name: 'app', branch: 'main', path: root, hostId: 'local' }])
  await assert.rejects(request('fileBase', { workspaceId: 'w1' }), (error) => error.code === 'invalid_params')
  await assert.rejects(request('fileBase', { workspaceId: 'w1', relativePath: '.env' }), (error) =>
    error.code === 'invalid_params' && /Secret/.test(error.message))
  await assert.rejects(request('fileBase', { workspaceId: 'w1', relativePath: '../x.py' }), (error) =>
    error.code === 'invalid_params' && /\.\./.test(error.message))
  await assert.rejects(request('fileBase', { workspaceId: 'nope', relativePath: 'app.py' }), (error) => error.code === 'unavailable')
})

test('a file on another host gets no marks and a reason, without running git there', async (t) => {
  const { request } = mountWorker(t, [{ id: 'r1', name: 'remote', branch: 'main', path: '/srv/app', hostId: 'ssh:box' }])
  const base = await request('fileBase', { workspaceId: 'r1', relativePath: 'app.py' })
  assert.equal(base.status, 'unavailable')
  assert.match(base.reason, /another host/)
})

test('editors hear headMoved once a commit moves HEAD', async (t) => {
  const root = await repo(t)
  const { request, posts } = mountWorker(t, [{ id: 'w1', name: 'app', branch: 'main', path: root, hostId: 'local' }])
  await request('fileBase', { workspaceId: 'w1', relativePath: 'app.py' })
  await request('fileBase', { workspaceId: 'w1', relativePath: 'app.py' })
  assert.deepEqual(posts.filter(([event]) => event === 'headMoved'), [])
  git(root, 'commit', '-q', '-am', 'two')
  const after = await request('fileBase', { workspaceId: 'w1', relativePath: 'app.py' })
  assert.equal(after.text, AFTER)
  assert.deepEqual(posts.filter(([event]) => event === 'headMoved'), [['headMoved', { workspaceId: 'w1' }]])
})

/** The selection the editor sends for the cursor in the changed `return` line. */
function changeSelection(blocks) {
  return {
    workspaceId: 'w1', relativePath: 'app.py', languageId: 'python',
    startLine: 2, startColumn: 1, endLine: 2, endColumn: 43,
    text: '    return sum(i.price for i in items)', surrounding: AFTER, surroundingStartLine: 1, trimmed: false,
    change: { blocks }
  }
}

test('explain as a change starts a turn labelled (change), with the old lines read by the worker', async (t) => {
  const root = await repo(t)
  const { request, posts } = mountWorker(t, [{ id: 'w1', name: 'app', branch: 'main', path: root, hostId: 'local' }])
  const blocks = diffLines(BEFORE, AFTER)
  assert.deepEqual(blocks.map((block) => block.kind), ['modified', 'deleted'])
  const modified = { ...blocks[0], newText: '    return sum(i.price for i in items)' }
  delete modified.kind
  assert.deepEqual(await request('explain', { selection: changeSelection([modified]), mode: 'overview' }), { started: true })
  const user = posts.findLast(([event]) => event === 'conversation')[1].turns.find((turn) => turn.role === 'user')
  assert.equal(user.text, 'Explain · app.py (change)')
  assert.deepEqual(user.selection, { relativePath: 'app.py', startLine: 2, endLine: 2, change: true })
})

test('a change with bad blocks is refused, and a plain explain stays plain', async (t) => {
  const root = await repo(t)
  const { request, posts } = mountWorker(t, [{ id: 'w1', name: 'app', branch: 'main', path: root, hostId: 'local' }])
  for (const blocks of [[], [{ oldStart: -1, oldLines: 1, newStart: 1, newLines: 1, newText: '' }], [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 0, newText: '' }], 'x']) {
    await assert.rejects(request('explain', { selection: changeSelection(blocks), mode: 'overview' }), (error) => error.code === 'invalid_params')
  }
  const plain = changeSelection([])
  delete plain.change
  await request('explain', { selection: plain, mode: 'breakdown' })
  const user = posts.findLast(([event]) => event === 'conversation')[1].turns.find((turn) => turn.role === 'user')
  assert.equal(user.text, 'Break it down · app.py')
  assert.equal(user.selection.change, undefined)
})

test('the change prompt has the old and new lines, where they are, and the mode wording', () => {
  const selection = changeSelection([])
  const prompt = formatChangeRequest(
    selection,
    {
      status: 'tracked',
      blocks: [
        { oldStart: 2, oldLines: 1, newStart: 2, newLines: 1, oldText: '    return sum(items)', newText: '    return sum(i.price for i in items)', trimmed: false },
        { oldStart: 5, oldLines: 2, newStart: 4, newLines: 0, oldText: 'def unused():\n    pass', newText: '', trimmed: false }
      ]
    },
    'overview'
  )
  assert.ok(prompt.startsWith(EXPLAIN_MODES.overview.changePrompt))
  assert.match(prompt, /what the code did before, what it does now, and why that matters/)
  assert.match(prompt, /Changed code: app\.py, line 2, compared with the last commit \(HEAD\)/)
  assert.match(prompt, /Change 1 of 2: line 2 now; line 2 at the last commit\./)
  assert.match(prompt, /Before \(last commit\):\n```python\n    return sum\(items\)\n```/)
  assert.match(prompt, /After \(now\):\n```python\n    return sum\(i\.price for i in items\)\n```/)
  // A deleted-only block says what was removed and where; it has no "After".
  assert.match(prompt, /Change 2 of 2: lines 5–6 of the last commit were removed; they stood after line 4 of the current file\.\nBefore \(last commit\):\n```python\ndef unused\(\):\n    pass\n```\n\n/)
  assert.match(prompt, /Exact selection \(python\):/)
})

test('each mode has its own change wording on top of its usual format', () => {
  assert.match(EXPLAIN_MODES.breakdown.changePrompt, /Breakdown diagram/)
  assert.match(EXPLAIN_MODES.breakdown.changePrompt, /\(new\) or \(changed\)/)
  assert.match(EXPLAIN_MODES.callTree.changePrompt, /which callers are affected/)
  assert.match(EXPLAIN_MODES.interactive.changePrompt, /explainer-walkthrough/)
  assert.match(EXPLAIN_MODES.interactive.changePrompt, /what the old code did at that point/)
})

test('the change prompt says when the file is new or renamed', () => {
  const selection = changeSelection([])
  const block = { oldStart: 0, oldLines: 0, newStart: 1, newLines: 4, oldText: '', newText: AFTER, trimmed: false }
  assert.match(formatChangeRequest(selection, { status: 'untracked', blocks: [block] }, 'overview'), /new since the last commit, so every line is added/)
  assert.match(formatChangeRequest(selection, { status: 'renamed', basePath: 'old.py', blocks: [block] }, 'overview'), /renamed from old\.py/)
  assert.match(formatChangeRequest(selection, { status: 'untracked', blocks: [block] }, 'overview'), /The change: lines 1–4 are new since the last commit\./)
})

test('the worker cuts each block\'s old lines from the committed text, within a budget', () => {
  const blocks = diffLines(BEFORE, AFTER).map(({ kind, ...block }) => ({ ...block, newText: kind === 'deleted' ? '' : 'new' }))
  assert.deepEqual(withOldLines(BEFORE, blocks), [
    { oldStart: 2, oldLines: 1, newStart: 2, newLines: 1, oldText: '    return sum(items)', newText: 'new', trimmed: false },
    { oldStart: 5, oldLines: 2, newStart: 4, newLines: 0, oldText: 'def unused():\n    pass', newText: '', trimmed: false }
  ])
  const huge = 'x'.repeat(60 * 1024)
  const [cut] = withOldLines(`${huge}\n`, [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, newText: huge }])
  assert.equal(cut.oldText.length, 48 * 1024)
  assert.equal(cut.trimmed, true)
})
