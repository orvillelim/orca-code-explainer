// Runs Orca's own CLI from the worker with fixed argument lists, only to show the Code Explainer
// tab: no host API lets a plugin pick which right-sidebar tab Orca shows.
// Adapted from the Goal panel plugin by orvillelim (`goal-panel/src/cli.ts`), whose pattern (a fixed app path
// tried before PATH, execFile with a timeout, keeping the JSON a refused command still prints)
// follows the MIT-licensed Regia plugin by cryptosecco; see NOTICE.md.
import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Where Orca's own CLI lives on macOS. Tried first: Orca starts the worker with a short PATH. */
export const ORCA_APP_CLI = '/Applications/Orca.app/Contents/Resources/bin/orca'
/** How long one CLI call may take before it counts as failed: showing a tab is quick or broken. */
export const CLI_TIMEOUT_MS = 5_000
/** `execFile` codes that mean the binary could not start, so the next candidate is tried. */
const SPAWN_ERRORS = new Set(['ENOENT', 'EACCES', 'ENOTDIR'])

/** A CLI failure the editor can show: `code` is the CLI's error code or one of ours. */
export class CliError extends Error {
  constructor(code, message, tried = []) {
    super(message)
    this.code = code
    this.tried = tried
  }
}

const unique = (values) => [...new Set(values.map((value) => value?.trim() ?? '').filter(Boolean))]

/**
 * The `orca` binaries to try, in order. `CODE_EXPLAINER_ORCA_CLI` replaces the list. It is meant for
 * tests (a fake or a missing binary) and left on on purpose: whoever can set Orca's environment
 * already runs code as you.
 */
export function orcaCandidates(env = process.env) {
  if (env.CODE_EXPLAINER_ORCA_CLI?.trim()) {
    return [env.CODE_EXPLAINER_ORCA_CLI.trim()]
  }
  return unique([ORCA_APP_CLI, env.ORCA_CLI_COMMAND, 'orca'])
}

/** The worker's environment with the usual Homebrew folders on PATH, for scripts the CLI starts. */
function cliEnv() {
  const path = process.env.PATH ?? ''
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(
    (dir) => !path.split(':').includes(dir)
  )
  return { ...process.env, PATH: [path, ...extra].filter(Boolean).join(':') }
}

/**
 * Runs one binary. Resolves `{ code, stdout, stderr, spawnError?, timedOut? }`; never rejects.
 * `spawnError` is set when the binary could not start at all (ENOENT, EACCES, ...).
 */
export function execRunner(bin, args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      { env: cliEnv(), timeout: options.timeoutMs ?? CLI_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error && SPAWN_ERRORS.has(error.code)) {
          resolve({ code: null, stdout: '', stderr: '', spawnError: error.code })
          return
        }
        // Another string code (output over maxBuffer, ...) ran the CLI but failed in Node.
        const failure = typeof error?.code === 'string' ? error.code : undefined
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : null) : 0,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          ...(failure ? { failure } : { timedOut: Boolean(error?.killed || error?.signal) })
        })
      }
    )
  })
}

/**
 * Runs `orca <args> --json` and returns its `result`. A refused command still prints
 * `{ ok: false, error }` on stdout: that becomes a CliError with the CLI's own code. When no
 * candidate starts, the code is `cli_not_found` and `tried` lists every path. `memory.good`
 * remembers the binary that answered, so later calls try it first.
 */
export async function runOrcaJson(args, options = {}) {
  const runner = options.runner ?? execRunner
  const listed = options.candidates ?? orcaCandidates()
  const good = options.memory?.good
  const candidates =
    good && listed.includes(good) ? [good, ...listed.filter((bin) => bin !== good)] : listed
  const command = `orca ${args.slice(0, 3).join(' ')}`
  const tried = []
  for (const bin of candidates) {
    tried.push(bin)
    const run = await runner(bin, [...args, '--json'], {
      timeoutMs: options.timeoutMs ?? CLI_TIMEOUT_MS
    })
    if (run.spawnError) {
      continue
    }
    if (run.failure) {
      throw new CliError('cli_error', `${command} failed (${run.failure}).`, tried)
    }
    if (run.timedOut) {
      throw new CliError('timeout', `${command} did not answer in time.`, tried)
    }
    let parsed
    try {
      parsed = JSON.parse(run.stdout)
    } catch {
      const said = `${run.stderr || run.stdout}`.trim().split('\n')[0] ?? ''
      throw new CliError('bad_output', `${command} did not print JSON${said ? `: ${said}` : '.'}`, tried)
    }
    if (options.memory) {
      options.memory.good = bin
    }
    if (!parsed || parsed.ok !== true) {
      throw new CliError(
        String(parsed?.error?.code ?? 'cli_error'),
        String(parsed?.error?.message ?? `${command} failed.`),
        tried
      )
    }
    return parsed.result
  }
  throw new CliError('cli_not_found', `Could not run Orca's CLI (tried ${tried.join(', ')}).`, tried)
}

function realPath(path) {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** This plugin's folder, as `orca plugin list` names a local source. */
export const PLUGIN_ROOT = realPath(fileURLToPath(new URL('..', import.meta.url))).replace(/\/$/, '')

/**
 * This plugin's key among `orca plugin list`'s rows, whose keys end with `.<id>`. A dev copy
 * (`local.<id>`) and an installed copy (`<publisher>.<id>`) can run side by side. Orca installs a
 * copy at `plugins/<key>/<content hash>/`, so a worker running from there is that row; a worker
 * anywhere else is the dev copy loaded from its folder.
 */
export function pickOwnKey(plugins, { id, root = PLUGIN_ROOT }) {
  const mine = (Array.isArray(plugins) ? plugins : []).filter(
    (plugin) => typeof plugin?.pluginKey === 'string' && plugin.pluginKey.endsWith(`.${id}`)
  )
  const folder = basename(root)
  const parent = basename(dirname(root))
  const installed = mine.find(
    (plugin) =>
      !plugin.isDev && (plugin.pluginKey === parent || plugin.source?.contentHash === folder)
  )
  const dev = installed ? undefined : mine.find((plugin) => plugin.isDev)
  const running = mine.find((plugin) => plugin.status === 'running')
  return (installed ?? dev ?? running ?? mine[0])?.pluginKey ?? null
}

/**
 * Shows one of this plugin's panels in Orca's right sidebar with `orca plugin open`. The plugin
 * key is looked up once and kept. Only `plugin_not_found` (the plugin was reinstalled or loaded as
 * a dev copy since) looks it up again, once; any other failure keeps the key and fails at once.
 */
export function createPanelRevealer({ id, panel, run = runOrcaJson, root = PLUGIN_ROOT }) {
  const memory = { good: null }
  let key = null
  const findKey = async () => {
    const listed = await run(['plugin', 'list'], { memory })
    const found = pickOwnKey(listed?.plugins, { id, root })
    if (!found) {
      throw new CliError('plugin_not_found', `Orca does not list a plugin with the id ${id}.`)
    }
    return found
  }
  const open = (pluginKey) => run(['plugin', 'open', pluginKey, '--panel', panel], { memory })
  return {
    async reveal() {
      const known = key
      key = known ?? (await findKey())
      try {
        await open(key)
      } catch (error) {
        if (error?.code !== 'plugin_not_found') {
          throw error
        }
        key = null
        if (!known) {
          throw error
        }
        key = await findKey()
        await open(key)
      }
      return { revealed: true, pluginKey: key }
    }
  }
}
