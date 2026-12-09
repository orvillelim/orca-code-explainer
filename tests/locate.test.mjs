import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import activate, { deactivate } from '../worker/main.mjs'
import { fileHasText, locateFile } from '../worker/project-reader.mjs'
import { repositoryFiles } from '../worker/git-base.mjs'
import { execFileSync } from 'node:child_process'
import { fingerprintText } from '../src/text-fingerprint.mjs'

const text = 'extends Node\n\nfunc ready():\n    print("hello")\n'
const fingerprint = { ...fingerprintText(text), lines: text.split('\n').length }

async function fixture(t, { cached, context, duplicate = false, firstName = 'main', third = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'code-explainer-locate-'))
  t.after(async () => {
    deactivate()
    await rm(root, { recursive: true, force: true })
  })
  const workspaces = ['first', 'second', ...(third ? ['third'] : [])].map((id) => ({
    id, name: id === 'first' ? firstName : 'main', branch: 'main', path: join(root, id), hostId: 'local'
  }))
  await Promise.all(workspaces.map((row) => mkdir(row.path)))
  await writeFile(join(workspaces[0].path, 'original.gd'), duplicate ? text : '# unrelated\n')
  await writeFile(join(workspaces[1].path, 'current.gd'), text)
  // Remembered places, as `[workspaceId, relativePath]`, stored under `<workspace id>-<text hash>`.
  const remembered = Object.fromEntries((cached ?? []).map(([workspaceId, relativePath]) => [
    `${workspaceId}-${fingerprint.hash}`, { relativePath, alsoMatches: [] }
  ]))
  const storage = new Map(cached ? [['locations', remembered]] : [])
  const handlers = new Map()
  const events = new Map()
  activate({
    events: { on: (name, handler) => events.set(name, handler) },
    storage: {
      get: async (key) => structuredClone(storage.get(key)),
      set: async (key, value) => { storage.set(key, structuredClone(value)) }
    },
    panels: { handle: (name, handler) => handlers.set(name, handler) },
    host: { call: async (method) => {
      if (method === 'workspace.list') return { workspaces }
      if (method === 'workspace.readContext') return context ?? { displayName: 'main', branch: 'main' }
      throw new Error(`Unexpected host call: ${method}`)
    } },
    log: () => {}
  })
  return { workspaces, storage, events, locate: () => handlers.get('locate')({ fingerprint }) }
}

test('the focused workspace wins over a cached copy at a different path', async (t) => {
  const { locate } = await fixture(t, {
    duplicate: true,
    cached: [['first', 'original.gd']],
    context: { workspaceId: 'second' }
  })
  assert.deepEqual(await locate(), {
    workspaceId: 'second', relativePath: 'current.gd', alsoMatches: []
  })
})

test('ambiguous workspace names still find the file in another project', async (t) => {
  const { locate } = await fixture(t)
  assert.deepEqual(await locate(), {
    workspaceId: 'second', relativePath: 'current.gd', alsoMatches: []
  })
})

test('a cached location is rechecked after its contents change', async (t) => {
  const { locate } = await fixture(t, { cached: [['first', 'original.gd']] })
  assert.equal((await locate()).workspaceId, 'second')
})

test('a cached path cannot leave its workspace', async (t) => {
  const { locate, workspaces } = await fixture(t, {
    cached: [['first', '../second/current.gd']]
  })
  assert.equal(await fileHasText(workspaces[0].path, '../second/current.gd', fingerprint), false)
  assert.equal((await locate()).workspaceId, 'second')
})

test('each workspace remembers its own copy of the same text', async (t) => {
  const { locate, storage } = await fixture(t, {
    duplicate: true,
    cached: [['first', 'original.gd'], ['second', 'current.gd']],
    context: { workspaceId: 'first' }
  })
  assert.deepEqual(await locate(), { workspaceId: 'first', relativePath: 'original.gd', alsoMatches: [] })
  assert.deepEqual(Object.keys(storage.get('locations')).sort(), [
    `first-${fingerprint.hash}`, `second-${fingerprint.hash}`
  ])
})

test('a found file is remembered under its workspace and text hash', async (t) => {
  const { locate, storage } = await fixture(t)
  await locate()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(storage.get('locations'), {
    [`second-${fingerprint.hash}`]: { relativePath: 'current.gd', alsoMatches: [] }
  })
})

test('removing a workspace forgets the files found in it', async (t) => {
  const { events, storage } = await fixture(t, {
    cached: [['first', 'original.gd'], ['second', 'current.gd'], ['removed-worktree', 'old.gd']]
  })
  // Orca names the removed workspace by its internal id, so the plugin compares with the list.
  await events.get('workspace.removed')({ workspaceId: 'repo::/somewhere', kind: 'worktree', path: '/somewhere' })
  assert.deepEqual(Object.keys(storage.get('locations')).sort(), [
    `first-${fingerprint.hash}`, `second-${fingerprint.hash}`
  ])
})

test('the workspaces that could be focused are searched before the others', async (t) => {
  // `first` is not named like the focused workspace, so its copy loses to `second`'s.
  const { locate } = await fixture(t, { duplicate: true, firstName: 'feature', third: true })
  assert.equal((await locate()).workspaceId, 'second')
})

test('lookup checks only the file types the editors open', async (t) => {
  const { workspaces, locate } = await fixture(t)
  const root = workspaces[1].path
  await writeFile(join(root, 'notes.txt'), text)
  assert.deepEqual(await locateFile(root, fingerprint, undefined, new Set(['.gd'])), ['current.gd'])
  assert.deepEqual((await locateFile(root, fingerprint)).sort(), ['current.gd', 'notes.txt'])
  // `.txt` is not one of the plugin's editor types, so the worker never reports it.
  assert.deepEqual((await locate()).alsoMatches, [])
})

test('lookup normalizes BOM and CRLF and respects cancellation', async (t) => {
  const { workspaces } = await fixture(t)
  const root = workspaces[1].path
  await writeFile(join(root, 'current.gd'), '\ufeff' + text.replaceAll('\n', '\r\n'))
  assert.equal(await fileHasText(root, 'current.gd', fingerprint), true)
  assert.deepEqual(await locateFile(root, fingerprint), ['current.gd'])
  assert.deepEqual(await locateFile(root, fingerprint, AbortSignal.abort()), [])
})

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' }).toString()

/** A repository with a committed, then edited `src/app.gd`, an untracked file and ignored output. */
async function repository(t) {
  const root = await mkdtemp(join(tmpdir(), 'code-explainer-locate-git-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  git(root, 'init', '-q', '-b', 'main')
  await mkdir(join(root, 'src'))
  await mkdir(join(root, 'Pods'))
  await writeFile(join(root, '.gitignore'), 'Pods/\n')
  await writeFile(join(root, 'src/app.gd'), 'extends Node\n')
  await writeFile(join(root, 'src/old.gd'), 'pass\n')
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'one')
  await writeFile(join(root, 'src/app.gd'), text)
  await writeFile(join(root, 'src/new.gd'), 'func f():\n    pass\n')
  await writeFile(join(root, 'Pods/generated.gd'), 'ignored\n')
  return root
}

test('git lists a project\'s files changed and untracked first, without ignored output', async (t) => {
  const root = await repository(t)
  const files = await repositoryFiles(root)
  assert.deepEqual(files.slice(0, 2).sort(), ['src/app.gd', 'src/new.gd'])
  assert.deepEqual([...files].sort(), ['.gitignore', 'src/app.gd', 'src/new.gd', 'src/old.gd'])
  const plain = await mkdtemp(join(tmpdir(), 'code-explainer-plain-'))
  t.after(() => rm(plain, { recursive: true, force: true }))
  assert.equal(await repositoryFiles(plain), null)
})

test('a changed file past the walk\'s file limit is still found, from git\'s list (Recon: 39,016 files)', async (t) => {
  const root = await repository(t)
  // walkLimit 0 stands for a project whose ignored folders use up the walk before src/ is reached.
  assert.deepEqual(await locateFile(root, fingerprint, undefined, new Set(['.gd']), { walkLimit: 0 }), [])
  assert.deepEqual(
    await locateFile(root, fingerprint, undefined, new Set(['.gd']), { listFiles: repositoryFiles, walkLimit: 0 }),
    ['src/app.gd']
  )
  // A file git ignores is still found by the walk.
  const ignoredText = 'ignored\n'
  const ignored = { ...fingerprintText(ignoredText), lines: 2 }
  assert.deepEqual(await locateFile(root, ignored, undefined, new Set(['.gd']), { listFiles: repositoryFiles }), ['Pods/generated.gd'])
})

test('locate logs the file it found, or that it found none', async (t) => {
  const root = await repository(t)
  const logs = []
  const handlers = new Map()
  t.after(() => deactivate())
  activate({
    events: { on: () => undefined },
    storage: { get: async () => null, set: async () => undefined },
    panels: { handle: (name, handler) => handlers.set(name, handler) },
    host: { call: async (method) => {
      if (method === 'workspace.list') return { workspaces: [{ id: 'w1', name: 'game', branch: 'main', path: root, hostId: 'local' }] }
      if (method === 'workspace.readContext') return { displayName: 'game', branch: 'main' }
      throw new Error(`Unexpected host call: ${method}`)
    } },
    log: (line) => logs.push(line)
  })
  assert.deepEqual(await handlers.get('locate')({ fingerprint }), { workspaceId: 'w1', relativePath: 'src/app.gd', alsoMatches: [] })
  const missing = { ...fingerprintText('nowhere\n'), lines: 2 }
  assert.equal((await handlers.get('locate')({ fingerprint: missing })).relativePath, null)
  assert.match(logs[0], /^locate: src\/app\.gd in w1 \(\d+ ms\)$/)
  assert.match(logs[1], /^locate: not found \(1 workspaces, \d+ ms\)$/)
})
