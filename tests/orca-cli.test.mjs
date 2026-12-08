import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import activate, { deactivate } from '../worker/main.mjs'
import {
  CLI_TIMEOUT_MS,
  CliError,
  ORCA_APP_CLI,
  createPanelRevealer,
  orcaCandidates,
  pickOwnKey,
  runOrcaJson
} from '../worker/orca-cli.mjs'

const FAKE = fileURLToPath(new URL('./fake-orca.mjs', import.meta.url))
const MISSING = join(tmpdir(), 'code-explainer-no-such-orca')
const INSTALLED_ROOT =
  '/Users/me/Library/Application Support/orca/plugins/orvillelim.code-explainer/7023c567ce3f41f03c834a0061a86e6fa0b2fccaf426b56fa84967b5eda0ae7f'
const listed = JSON.parse(
  await readFile(new URL('./fixtures/plugin-list.json', import.meta.url), 'utf8')
).result.plugins

/** Runs `fn` with the fake CLI's mode set, and returns the argument lists it was called with. */
async function withFake(t, mode, fn) {
  const dir = await mkdtemp(join(tmpdir(), 'code-explainer-cli-'))
  const log = join(dir, 'calls.log')
  const saved = { mode: process.env.FAKE_ORCA_MODE, log: process.env.FAKE_ORCA_LOG }
  process.env.FAKE_ORCA_MODE = mode
  process.env.FAKE_ORCA_LOG = log
  t.after(async () => {
    process.env.FAKE_ORCA_MODE = saved.mode ?? ''
    process.env.FAKE_ORCA_LOG = saved.log ?? ''
    await rm(dir, { recursive: true, force: true })
  })
  await fn()
  const text = await readFile(log, 'utf8').catch(() => '')
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

test('the app CLI is tried before ORCA_CLI_COMMAND and PATH', () => {
  assert.deepEqual(orcaCandidates({ ORCA_CLI_COMMAND: '/opt/orca/bin/orca' }), [
    ORCA_APP_CLI,
    '/opt/orca/bin/orca',
    'orca'
  ])
  assert.deepEqual(orcaCandidates({}), [ORCA_APP_CLI, 'orca'])
  assert.deepEqual(orcaCandidates({ ORCA_CLI_COMMAND: ` ${ORCA_APP_CLI} ` }), [ORCA_APP_CLI, 'orca'])
  assert.deepEqual(orcaCandidates({ CODE_EXPLAINER_ORCA_CLI: '/tmp/fake', ORCA_CLI_COMMAND: 'x' }), [
    '/tmp/fake'
  ])
})

test('a missing binary is skipped and the next candidate answers', async (t) => {
  let result
  const calls = await withFake(t, 'ok', async () => {
    result = await runOrcaJson(['plugin', 'list'], { candidates: [MISSING, FAKE] })
  })
  assert.equal(result.plugins.length, 3)
  assert.deepEqual(calls, [['plugin', 'list', '--json']])
})

test('the candidate that answered is tried first next time', async () => {
  const order = []
  const runner = async (bin) => {
    order.push(bin)
    return bin === 'b'
      ? { code: 0, stdout: '{"ok":true,"result":1}', stderr: '' }
      : { code: null, stdout: '', stderr: '', spawnError: 'ENOENT' }
  }
  const memory = { good: null }
  await runOrcaJson(['plugin', 'list'], { runner, candidates: ['a', 'b', 'c'], memory })
  assert.equal(memory.good, 'b')
  order.length = 0
  await runOrcaJson(['plugin', 'list'], { runner, candidates: ['a', 'b', 'c'], memory })
  assert.deepEqual(order, ['b'])
})

test('no binary at all is cli_not_found, listing every path tried', async () => {
  await assert.rejects(
    runOrcaJson(['plugin', 'list'], { candidates: [MISSING, `${MISSING}-2`] }),
    (error) =>
      error instanceof CliError &&
      error.code === 'cli_not_found' &&
      error.tried.length === 2 &&
      error.message.includes(MISSING)
  )
})

test('a CLI that does not answer in time is stopped with a timeout', async (t) => {
  const started = Date.now()
  await withFake(t, 'hang', async () => {
    await assert.rejects(
      runOrcaJson(['plugin', 'list'], { candidates: [FAKE], timeoutMs: 300 }),
      (error) => error instanceof CliError && error.code === 'timeout'
    )
  })
  assert.ok(Date.now() - started < 5000, 'the timeout stopped the CLI')
})

test('a refused command keeps the CLI error code', async (t) => {
  await withFake(t, 'refuse', async () => {
    await assert.rejects(
      runOrcaJson(['plugin', 'open', 'local.code-explainer', '--panel', 'explain'], {
        candidates: [FAKE]
      }),
      (error) => error.code === 'no_workspace' && /No workspace/.test(error.message)
    )
  })
})

test('output that is not JSON is bad_output with what the CLI said', async (t) => {
  await withFake(t, 'garbage', async () => {
    await assert.rejects(
      runOrcaJson(['plugin', 'list'], { candidates: [FAKE] }),
      (error) => error.code === 'bad_output' && /something went wrong/.test(error.message)
    )
  })
})

test('a dev folder picks the dev copy, an installed folder its own key', () => {
  const id = 'code-explainer'
  assert.equal(pickOwnKey(listed, { id, root: '/Users/me/src/code-explainer' }), 'local.code-explainer')
  assert.equal(pickOwnKey(listed, { id, root: INSTALLED_ROOT }), 'orvillelim.code-explainer')
  // Matched by folder name alone when the content hash differs (an update in progress).
  assert.equal(
    pickOwnKey(listed, {
      id,
      root: '/x/plugins/orvillelim.code-explainer/0000'
    }),
    'orvillelim.code-explainer'
  )
  assert.equal(
    pickOwnKey(listed.filter((row) => !row.isDev), { id, root: '/elsewhere' }),
    'orvillelim.code-explainer'
  )
  assert.equal(pickOwnKey(listed, { id: 'goal-panel', root: '/elsewhere' }), null)
  assert.equal(pickOwnKey(undefined, { id, root: '/elsewhere' }), null)
})

test('the revealer finds its key once, then only opens the panel', async (t) => {
  const saved = process.env.CODE_EXPLAINER_ORCA_CLI
  process.env.CODE_EXPLAINER_ORCA_CLI = FAKE
  t.after(() => {
    process.env.CODE_EXPLAINER_ORCA_CLI = saved ?? ''
  })
  const revealer = createPanelRevealer({ id: 'code-explainer', panel: 'explain', root: '/dev/folder' })
  const calls = await withFake(t, 'ok', async () => {
    assert.deepEqual(await revealer.reveal(), { revealed: true, pluginKey: 'local.code-explainer' })
    assert.deepEqual(await revealer.reveal(), { revealed: true, pluginKey: 'local.code-explainer' })
  })
  assert.deepEqual(calls, [
    ['plugin', 'list', '--json'],
    ['plugin', 'open', 'local.code-explainer', '--panel', 'explain', '--json'],
    ['plugin', 'open', 'local.code-explainer', '--panel', 'explain', '--json']
  ])
})

test('a stale key is looked up again once', async () => {
  const calls = []
  let key = 'stale.code-explainer'
  const run = async (args) => {
    calls.push(args.join(' '))
    if (args[1] === 'list') {
      return { plugins: [{ pluginKey: key, status: 'running', isDev: true }] }
    }
    if (args[2] === 'stale.code-explainer') {
      throw new CliError('plugin_not_found', 'gone')
    }
    return {}
  }
  const revealer = createPanelRevealer({ id: 'code-explainer', panel: 'explain', run, root: '/d' })
  await assert.rejects(revealer.reveal(), /gone/)
  // The first lookup failed, so the next call looks it up again rather than retrying.
  key = 'local.code-explainer'
  assert.equal((await revealer.reveal()).pluginKey, 'local.code-explainer')
  key = 'stale.code-explainer'
  calls.length = 0
  const second = createPanelRevealer({ id: 'code-explainer', panel: 'explain', run, root: '/d' })
  key = 'local.code-explainer'
  await second.reveal()
  key = 'other.code-explainer'
  await second.reveal()
  assert.deepEqual(calls, [
    'plugin list',
    'plugin open local.code-explainer --panel explain',
    'plugin open local.code-explainer --panel explain'
  ])
})

test('any other failure keeps the key and fails at once, with no retry', async () => {
  const calls = []
  let refuse = true
  const run = async (args) => {
    calls.push(args.join(' '))
    if (args[1] === 'list') {
      return { plugins: [{ pluginKey: 'local.code-explainer', status: 'running', isDev: true }] }
    }
    if (refuse) {
      throw new CliError('no_workspace', 'No workspace is showing.')
    }
    return {}
  }
  const revealer = createPanelRevealer({ id: 'code-explainer', panel: 'explain', run, root: '/d' })
  await assert.rejects(revealer.reveal(), (error) => error.code === 'no_workspace')
  await assert.rejects(revealer.reveal(), (error) => error.code === 'no_workspace')
  refuse = false
  await revealer.reveal()
  assert.deepEqual(calls, [
    'plugin list',
    'plugin open local.code-explainer --panel explain',
    'plugin open local.code-explainer --panel explain',
    'plugin open local.code-explainer --panel explain'
  ])
})

test('a CLI that started but failed in Node is cli_error, not a missing binary', async () => {
  const order = []
  const runner = async (bin) => {
    order.push(bin)
    return { code: null, stdout: '', stderr: '', failure: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }
  }
  await assert.rejects(
    runOrcaJson(['plugin', 'list'], { runner, candidates: ['a', 'b'] }),
    (error) => error.code === 'cli_error' && /MAXBUFFER/.test(error.message)
  )
  assert.deepEqual(order, ['a'])
})

test('one CLI call waits at most 5 seconds by default', async () => {
  let timeout
  const runner = async (bin, args, options) => {
    timeout = options.timeoutMs
    return { code: 0, stdout: '{"ok":true,"result":{}}', stderr: '' }
  }
  await runOrcaJson(['plugin', 'list'], { runner, candidates: ['a'] })
  assert.equal(timeout, CLI_TIMEOUT_MS)
  assert.equal(CLI_TIMEOUT_MS, 5000)
})

/** The worker with its requests and commands, and a revealer stand-in. */
function mountWorker(t, revealer) {
  const handlers = new Map()
  const commands = new Map()
  const logs = []
  activate(
    {
      events: { on: () => undefined },
      storage: { get: async () => null, set: async () => undefined },
      settings: { get: async () => undefined },
      panels: { handle: (name, handler) => handlers.set(name, handler), post: () => undefined },
      commands: { register: (id, handler) => commands.set(id, handler) },
      host: { call: async () => ({ workspaces: [] }) },
      log: (line) => logs.push(line)
    },
    revealer ? { revealer } : {}
  )
  t.after(() => deactivate())
  return { handlers, commands, logs }
}

test('revealPanel and the palette command show the tab', async (t) => {
  const { handlers, commands } = mountWorker(t, {
    reveal: async () => ({ revealed: true, pluginKey: 'local.code-explainer' })
  })
  assert.deepEqual(await handlers.get('revealPanel')(), {
    revealed: true,
    pluginKey: 'local.code-explainer'
  })
  assert.match(await commands.get('code-explainer.revealPanel')(), /local\.code-explainer/)
})

test('a missing CLI is a clear unavailable error, logged, and the worker keeps answering', async (t) => {
  const saved = process.env.CODE_EXPLAINER_ORCA_CLI
  process.env.CODE_EXPLAINER_ORCA_CLI = MISSING
  t.after(() => {
    process.env.CODE_EXPLAINER_ORCA_CLI = saved ?? ''
  })
  const { handlers, commands, logs } = mountWorker(t)
  await assert.rejects(
    handlers.get('revealPanel')(),
    (error) =>
      error.code === 'unavailable' &&
      /cli_not_found/.test(error.message) &&
      error.message.includes(MISSING)
  )
  await assert.rejects(commands.get('code-explainer.revealPanel')(), /Could not show/)
  assert.ok(logs.some((line) => line.includes('could not show the Code Explainer tab')))
  assert.equal((await handlers.get('state')({ workspaceId: 'w1' })).workspaceId, 'w1')
})
