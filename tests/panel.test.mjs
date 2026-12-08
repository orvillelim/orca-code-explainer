import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import activate, { deactivate } from '../worker/main.mjs'
import { placeholderFor, workspaceTitle } from '../src/panel/panel-view.ts'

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
    { workspaceId: 'repo::/b', name: 'app', local: true }
  )
  // Without an id, the display name and branch pick the row.
  assert.deepEqual(
    await request('focus', { context: { displayName: 'app', branch: 'main' } }),
    { workspaceId: 'repo::/a', name: 'app', local: true }
  )
  assert.equal((await request('focus', { context: { workspaceId: 'repo::/r', displayName: 'remote', branch: 'main' } })).local, false)
})

test('focus with no workspace, or one Orca does not list, says so', async (t) => {
  const { request } = mountWorker(t)
  assert.deepEqual(await request('focus', { context: null }), { workspaceId: null, name: null, local: false })
  assert.deepEqual(
    await request('focus', { context: { workspaceId: 'bot-1', displayName: 'Usagi', branch: '' } }),
    { workspaceId: 'bot-1', name: 'Usagi', local: false }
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

/** A real project folder, so `explain` passes its checks; the agent itself is never reached. */
async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'code-explainer-panel-'))
  await writeFile(join(root, 'x.ts'), 'export const x = 1\n')
  t.after(() => rm(root, { recursive: true, force: true }))
  return [{ id: 'w1', name: 'proj', branch: 'main', path: root, hostId: 'local' }]
}

const selection = {
  workspaceId: 'w1', relativePath: 'x.ts', languageId: 'typescript',
  startLine: 1, startColumn: 1, endLine: 1, endColumn: 19,
  text: 'export const x = 1', surrounding: 'export const x = 1', surroundingStartLine: 1, trimmed: false
}

test('explain shows the tab and says so', async (t) => {
  let reveals = 0
  const { request } = mountWorker(t, {
    workspaces: await project(t),
    revealer: { reveal: async () => { reveals += 1; return { revealed: true, pluginKey: 'k' } } }
  })
  const answer = await request('explain', { selection, mode: 'overview' })
  assert.deepEqual(answer, { started: true, revealed: true })
  assert.equal(reveals, 1)
})

test('explain still starts when the tab cannot be shown, and tells the editor and the tab', async (t) => {
  const { request, posts } = mountWorker(t, {
    workspaces: await project(t),
    revealer: { reveal: async () => { throw Object.assign(new Error('No workspace is showing.'), { code: 'no_workspace' }) } }
  })
  const answer = await request('explain', { selection, mode: 'overview' })
  assert.equal(answer.started, true)
  assert.equal(answer.revealed, false)
  assert.match(answer.revealError, /no_workspace.*No workspace is showing/)
  const failed = posts.find(([event]) => event === 'revealFailed')
  assert.deepEqual(failed?.[1], { workspaceId: 'w1', message: answer.revealError })
  // The turn is running in the conversation the tab shows.
  assert.ok(posts.some(([event, payload]) => event === 'conversation' && payload.busy))
})

test('the tab names each state it can be in', () => {
  assert.match(placeholderFor({ kind: 'loading' }), /Loading/)
  assert.match(placeholderFor({ kind: 'no-workspace' }), /Open a workspace/)
  assert.match(placeholderFor({ kind: 'not-a-project' }), /project workspaces on this computer/)
  assert.match(placeholderFor({ kind: 'error', message: 'boom' }), /Could not load the conversation: boom/)
})

test('the tab title is the workspace, with its branch when it differs', () => {
  assert.equal(workspaceTitle({ name: 'app' }, { displayName: 'app', branch: 'feature' }), 'app · feature')
  assert.equal(workspaceTitle({ name: 'main' }, { displayName: 'main', branch: 'main' }), 'main')
  assert.equal(workspaceTitle({ name: null }, { displayName: 'Usagi', branch: '' }), 'Usagi')
  assert.equal(workspaceTitle({ name: null }, null), 'Code Explainer')
})
