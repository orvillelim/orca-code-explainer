import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import activate, { deactivate } from '../worker/main.mjs'
import { contextKey } from '../src/workspace-change-listener.mjs'
import { SOURCE_FIRST_HINT } from '../src/shared/constants.mjs'
import {
  createFocusTracker,
  placeholderFor,
  revealFailureIsStale,
  workspaceTitle
} from '../src/panel/panel-view.ts'

const WORKSPACES = [
  { id: 'repo::/a', name: 'app', branch: 'main', path: '/a', hostId: 'local' },
  { id: 'repo::/b', name: 'app', branch: 'feature', path: '/b', hostId: 'local' },
  { id: 'repo::/r', name: 'remote', branch: 'main', path: '/r', hostId: 'ssh-1' }
]

/** The worker on a stand-in host; `posts` records what it sent to the tab and editors. */
function mountWorker(t, { workspaces = WORKSPACES, context = null, revealer } = {}) {
  const handlers = new Map()
  const posts = []
  activate(
    {
      events: { on: () => undefined },
      storage: { get: async () => null, set: async () => undefined },
      // Why the model settings never answer: a turn waits on them before it starts an agent CLI,
      // so no test can run a real agent.
      settings: { get: (key) => (key === 'provider' ? Promise.resolve('claude') : new Promise(() => undefined)) },
      panels: {
        handle: (name, handler) => handlers.set(name, handler),
        post: (event, payload) => posts.push([event, payload])
      },
      commands: { register: () => undefined },
      host: {
        call: async (method) => {
          if (method === 'workspace.list') return { workspaces }
          if (method === 'workspace.readContext') return context
          throw new Error(`Unexpected host call: ${method}`)
        }
      },
      log: () => undefined
    },
    { revealer: revealer ?? { reveal: async () => ({ revealed: true, pluginKey: 'local.code-explainer' }) } }
  )
  t.after(() => deactivate())
  const request = (name, input) => handlers.get(name)(input)
  return { request, posts }
}

test('focus maps the focused workspace to the id conversations are keyed by', async (t) => {
  const { request } = mountWorker(t)
  assert.deepEqual(
    await request('focus', { context: { workspaceId: 'repo::/b', displayName: 'app', branch: 'feature' } }),
    { workspaceId: 'repo::/b', name: 'app', branch: 'feature', local: true }
  )
  // Without an id, the display name and branch pick the row.
  assert.deepEqual(
    await request('focus', { context: { displayName: 'app', branch: 'main' } }),
    { workspaceId: 'repo::/a', name: 'app', branch: 'main', local: true }
  )
  assert.equal((await request('focus', { context: { workspaceId: 'repo::/r', displayName: 'remote', branch: 'main' } })).local, false)
})

test('focus with no workspace, or one Orca does not list, says so', async (t) => {
  const { request } = mountWorker(t)
  assert.deepEqual(await request('focus', { context: null }), { workspaceId: null, name: null, branch: null, local: false })
  assert.deepEqual(
    await request('focus', { context: { workspaceId: 'bot-1', displayName: 'Usagi', branch: '' } }),
    { workspaceId: 'bot-1', name: 'Usagi', branch: '', local: false }
  )
})

test('focus without a context reads the focused workspace itself', async (t) => {
  const { request } = mountWorker(t, { context: { workspaceId: 'repo::/a', displayName: 'app', branch: 'main' } })
  assert.equal((await request('focus', undefined)).workspaceId, 'repo::/a')
})

test('stepLines from the tab reach the editors, checked', async (t) => {
  const { request, posts } = mountWorker(t)
  assert.deepEqual(
    await request('stepLines', { workspaceId: 'repo::/a', relativePath: 'src/x.ts', lines: [3, 7] }),
    { sent: true }
  )
  await request('stepLines', { workspaceId: 'repo::/a', relativePath: null, lines: null })
  await request('stepLines', { workspaceId: 'repo::/a', relativePath: 'src/x.ts', lines: [0, 'x'] })
  assert.deepEqual(posts, [
    ['stepLines', { workspaceId: 'repo::/a', relativePath: 'src/x.ts', lines: [3, 7] }],
    ['stepLines', { workspaceId: 'repo::/a', relativePath: null, lines: null }],
    ['stepLines', { workspaceId: 'repo::/a', relativePath: 'src/x.ts', lines: null }]
  ])
  await assert.rejects(request('stepLines', {}), (error) => error.code === 'invalid_params')
})

/** Real project folders, so `explain` passes its checks; the agent itself is never reached. */
async function projects(t, count = 1) {
  const rows = []
  for (let i = 1; i <= count; i += 1) {
    const root = await mkdtemp(join(tmpdir(), 'code-explainer-panel-'))
    await writeFile(join(root, 'x.ts'), 'export const x = 1\n')
    t.after(() => rm(root, { recursive: true, force: true }))
    rows.push({ id: `w${i}`, name: `proj${i}`, branch: i === 1 ? 'main' : `topic-${i}`, path: root, hostId: 'local' })
  }
  return rows
}

const selection = {
  workspaceId: 'w1', relativePath: 'x.ts', languageId: 'typescript',
  startLine: 1, startColumn: 1, endLine: 1, endColumn: 19,
  text: 'export const x = 1', surrounding: 'export const x = 1', surroundingStartLine: 1, trimmed: false
}

/** Lets the explain's background reveal settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

test('explain answers at once and shows the tab in the background', async (t) => {
  let reveals = 0
  let release
  const { request, posts } = mountWorker(t, {
    workspaces: await projects(t),
    revealer: {
      reveal: () => {
        reveals += 1
        // A slow CLI: the explain must not wait for it.
        return new Promise((resolve) => { release = () => resolve({ revealed: true, pluginKey: 'k' }) })
      }
    }
  })
  assert.deepEqual(await request('explain', { selection, mode: 'overview' }), { started: true })
  assert.equal(reveals, 1)
  release()
  await settle()
  assert.equal(posts.filter(([event]) => event === 'revealFailed').length, 0)
})

test('explain still starts when the tab cannot be shown, and tells the editor that asked and the tab', async (t) => {
  const { request, posts } = mountWorker(t, {
    workspaces: await projects(t),
    revealer: { reveal: async () => { throw Object.assign(new Error('No workspace is showing.'), { code: 'no_workspace' }) } }
  })
  assert.deepEqual(await request('explain', { selection, mode: 'overview', requestId: 'req-1' }), { started: true })
  await settle()
  const failed = posts.find(([event]) => event === 'revealFailed')?.[1]
  assert.equal(failed.workspaceId, 'w1')
  assert.equal(failed.requestId, 'req-1')
  assert.match(failed.message, /no_workspace.*No workspace is showing/)
  // The failure names the turn the explain started, which is running in the conversation.
  const running = posts.findLast(([event, payload]) => event === 'conversation' && payload.busy)?.[1]
  assert.equal(running.turns.findLast((turn) => turn.role === 'user').id, failed.turnId)
})

// Regression (review #1): the editor explains into the workspace `locate` picked, which can be
// another than Orca's focused one. The tab must show that conversation, not the focused one.
test('the tab shows the conversation an explain went to until the focus moves', async (t) => {
  const workspaces = await projects(t, 2)
  const focusedContext = { workspaceId: 'w1', displayName: 'proj1', branch: 'main', terminals: [] }
  const { request, posts } = mountWorker(t, { workspaces, context: focusedContext })
  await request('explain', { selection: { ...selection, workspaceId: 'w2' }, mode: 'overview' })
  await settle()
  assert.deepEqual(posts.find(([event]) => event === 'focusConversation')?.[1], {
    workspaceId: 'w2', name: 'proj2', branch: 'topic-2'
  })
  // A tab that opens now, or hears the same focus again (a terminal changed), still gets w2.
  const sameFocus = { ...focusedContext, terminals: [{ id: 't1', title: 'claude' }] }
  assert.equal((await request('focus', { context: sameFocus })).workspaceId, 'w2')
  assert.equal((await request('focus', undefined)).workspaceId, 'w2')
  // The person focuses another workspace: the tab follows Orca's focus again from then on.
  const other = { workspaceId: 'w2', displayName: 'proj2', branch: 'topic-2', terminals: [] }
  assert.equal((await request('focus', { context: other })).workspaceId, 'w2')
  assert.equal((await request('focus', { context: focusedContext })).workspaceId, 'w1')
})

// Regression (review #2): `workspace.changed` also fires when a terminal in the focused workspace
// opens, closes or is renamed. Only a change of workspace may reload the tab.
test('terminal changes in the focused workspace do not count as a focus change', () => {
  const tracker = createFocusTracker(contextKey)
  const base = { workspaceId: 'w1', displayName: 'proj1', branch: 'main', terminals: [] }
  assert.equal(tracker.changed(base), true)
  assert.equal(tracker.changed({ ...base, terminals: [{ id: 't1' }] }), false)
  assert.equal(tracker.changed({ ...base, terminals: [{ id: 't1', title: 'renamed' }] }), false)
  assert.equal(tracker.changed({ ...base, terminals: [] }), false)
  assert.equal(tracker.changed({ ...base, workspaceId: 'w2', displayName: 'proj2' }), true)
  assert.equal(tracker.changed(base), true)
  assert.equal(tracker.changed(null), true)
  assert.equal(tracker.changed(null), false)
  assert.equal(contextKey({ ...base, terminals: [{ id: 'x' }] }), contextKey(base))
})

test('the tab keeps its note for the turn that failed to show it, until a newer question', () => {
  const failure = { message: 'no CLI', turnId: 'u2' }
  const turns = [
    { id: 'u1', role: 'user' }, { id: 'a1', role: 'assistant' },
    { id: 'u2', role: 'user' }, { id: 'a2', role: 'assistant' }
  ]
  assert.equal(revealFailureIsStale(failure, turns), false)
  assert.equal(revealFailureIsStale(failure, [...turns, { id: 'u3', role: 'user' }]), true)
  assert.equal(revealFailureIsStale({ message: 'no CLI' }, [...turns, { id: 'u3', role: 'user' }]), false)
})

test('the tab names each state it can be in', () => {
  assert.match(placeholderFor({ kind: 'loading' }), /Loading/)
  assert.match(placeholderFor({ kind: 'no-workspace' }), /Open a workspace/)
  assert.match(placeholderFor({ kind: 'not-a-project' }), /project workspaces on this computer/)
  assert.match(placeholderFor({ kind: 'error', message: 'boom' }), /Could not load the conversation: boom/)
  // The empty conversation also says why a .ts or .md file can show no Explain menu.
  assert.match(SOURCE_FIRST_HINT, /\.ts, \.js, \.json, \.md/)
  assert.match(SOURCE_FIRST_HINT, /Pick Code Explainer beside Source/)
})

test('the tab title is the workspace, with its branch when it differs', () => {
  assert.equal(workspaceTitle({ name: 'app' }, { displayName: 'app', branch: 'feature' }), 'app · feature')
  assert.equal(workspaceTitle({ name: 'main' }, { displayName: 'main', branch: 'main' }), 'main')
  assert.equal(workspaceTitle({ name: null }, { displayName: 'Usagi', branch: '' }), 'Usagi')
  assert.equal(workspaceTitle({ name: null }, null), 'Code Explainer')
  // An explained workspace carries its own branch, not the focused one's.
  assert.equal(workspaceTitle({ name: 'proj2', branch: 'topic-2' }, { displayName: 'proj1', branch: 'main' }), 'proj2 · topic-2')
})
