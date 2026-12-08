// The committed text of a project file (its version at HEAD), so the editor can mark what changed
// since the last commit. Read-only git only: `rev-parse`, `ls-files`, `show` and `diff`, each run
// with execFile (no shell), a timeout, an output cap and `--` or `./` before every path.
import { execFile } from 'node:child_process'
import { posix } from 'node:path'
import { isSecretFile, projectFile } from './project-reader.mjs'

/** The largest committed text sent to the editor: answers to the frame are at most 1 MiB of JSON. */
export const BASE_MAX_BYTES = 512 * 1024
/** How long one git call may take: the reads are local and small, so slower means stuck. */
export const GIT_TIMEOUT_MS = 5_000
/** Output cap for listings (`diff --name-status`): a huge staged change is not worth waiting for. */
const LIST_MAX_BYTES = 4 * 1024 * 1024
/** `execFile` codes that mean git could not start at all. */
const SPAWN_ERRORS = new Set(['ENOENT', 'EACCES', 'ENOTDIR'])

/**
 * Why a file has no committed text to compare with. `refused` and `failed` carry the reason; the
 * others are states, not errors.
 * @typedef {'tracked' | 'renamed' | 'added' | 'untracked' | 'no-commits' | 'not-git' | 'unavailable'} BaseStatus
 */

/** A refusal the editor shows as is: a secret, a path outside the project, binary or too large. */
export class BaseRefused extends Error {
  constructor(message) {
    super(message)
    this.code = 'invalid_params'
  }
}

/** Orca starts the worker with a short PATH; git lives in one of these on macOS and Linux. */
function gitEnv(env = process.env) {
  const path = env.PATH ?? ''
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(
    (dir) => !path.split(':').includes(dir)
  )
  return {
    ...env,
    PATH: [path, ...extra].filter(Boolean).join(':'),
    // Reads only: never take the index lock or refresh the index on disk.
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C'
  }
}

/**
 * Runs `git <args>` in `cwd`. Resolves `{ code, stdout, stderr, spawnError?, failure? }` and never
 * rejects; `stdout` is a Buffer so binary and non-UTF-8 output can be told apart.
 */
export function runGit(cwd, args, { maxBytes = BASE_MAX_BYTES + 1, timeoutMs = GIT_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=off', '-c', 'color.ui=false', ...args],
      { cwd, env: gitEnv(), timeout: timeoutMs, maxBuffer: maxBytes, encoding: 'buffer' },
      (error, stdout, stderr) => {
        if (error && SPAWN_ERRORS.has(error.code)) {
          resolve({ code: null, stdout: Buffer.alloc(0), stderr: '', spawnError: error.code })
          return
        }
        const failure =
          error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
            ? 'too-large'
            : error?.killed || error?.signal
              ? 'timeout'
              : undefined
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : null) : 0,
          stdout: stdout ?? Buffer.alloc(0),
          stderr: String(stderr ?? ''),
          ...(failure ? { failure } : {})
        })
      }
    )
  })
}

/**
 * A workspace-relative path as git and this plugin read it: `/`-separated, no `.` or `..` parts,
 * not absolute. Refuses anything else, and secret files.
 */
export function checkRelativePath(relativePath) {
  if (typeof relativePath !== 'string' || !relativePath.trim() || relativePath.includes('\0')) {
    throw new BaseRefused('A file path inside the project is required.')
  }
  const slashed = relativePath.replace(/\\/g, '/')
  if (posix.isAbsolute(slashed) || /^[a-zA-Z]:/.test(slashed)) {
    throw new BaseRefused('The path must be relative to the project folder.')
  }
  if (slashed.split('/').some((part) => part === '..')) {
    throw new BaseRefused('The path must stay inside the project folder ("..").')
  }
  const normalized = posix.normalize(slashed).replace(/^\.\//, '')
  if (isSecretFile(normalized)) {
    throw new BaseRefused('Secret and key files are not read.')
  }
  return normalized
}

/** A committed blob as text, or a refusal when it is binary or too large. */
function blobText(result, relativePath) {
  if (result.failure === 'too-large' || result.stdout.length > BASE_MAX_BYTES) {
    throw new BaseRefused(
      `${relativePath} is over ${BASE_MAX_BYTES / 1024} KiB at the last commit, too large to compare.`
    )
  }
  if (result.stdout.includes(0)) {
    throw new BaseRefused(`${relativePath} is a binary file at the last commit.`)
  }
  return result.stdout.toString('utf8')
}

/** Why git gave no answer, as a short reason the editor can show. */
function unavailable(result) {
  if (result.spawnError) {
    return { status: 'unavailable', text: '', head: null, reason: 'Git is not installed or not on PATH.' }
  }
  if (result.failure === 'timeout') {
    return { status: 'unavailable', text: '', head: null, reason: 'Git took too long to answer.' }
  }
  return null
}

/**
 * The staged rename that ends at `relativePath`, as its old path, or null. Paths are relative to
 * the repository's top level, as `diff --name-status` prints them.
 */
async function renamedFrom(root, topLevelPrefix, relativePath, run) {
  const listing = await run(
    root,
    ['diff', '--cached', '--name-status', '-M', '-z', '--no-ext-diff', 'HEAD', '--'],
    { maxBytes: LIST_MAX_BYTES }
  )
  if (listing.code !== 0) {
    return null
  }
  const target = posix.join(topLevelPrefix, relativePath)
  const fields = listing.stdout.toString('utf8').split('\0')
  for (let i = 0; i < fields.length; ) {
    const status = fields[i]
    if (status.startsWith('R') || status.startsWith('C')) {
      const [from, to] = [fields[i + 1], fields[i + 2]]
      if (status.startsWith('R') && to === target) {
        return from
      }
      i += 3
    } else {
      i += 2
    }
  }
  return null
}

/**
 * The text of `relativePath` (inside the project folder `root`) at the last commit, and how it
 * relates to the repository:
 * - `tracked`: in HEAD, `text` is its committed text.
 * - `renamed`: a staged rename; `text` is the old file's committed text and `basePath` its path
 *   relative to `root`.
 * - `added` (staged, not in HEAD), `untracked`, `no-commits`: `text` is empty, so every line is new.
 * - `not-git` (no repository) and `unavailable` (git missing or stuck): no marks; `reason` says why.
 * Throws `BaseRefused` for secrets, paths leaving the project, binary and too-large files.
 * @param {string} root
 * @param {string} relativePath
 * @param {{ run?: typeof runGit }} [options]
 * @returns {Promise<{ status: BaseStatus, text: string, head: string | null, basePath?: string, reason?: string }>}
 */
export async function readFileBase(root, relativePath, { run = runGit } = {}) {
  const path = checkRelativePath(relativePath)
  try {
    await projectFile(root, path)
  } catch (error) {
    // A file deleted since it was opened still compares with its committed text.
    if (error?.code !== 'ENOENT') {
      throw new BaseRefused('The file is outside this project folder.')
    }
  }

  const repo = await run(root, ['rev-parse', '--show-prefix'])
  const noAnswer = unavailable(repo)
  if (noAnswer) {
    return noAnswer
  }
  if (repo.code !== 0) {
    return { status: 'not-git', text: '', head: null, reason: 'This folder is not a Git repository.' }
  }
  // Where `root` sits inside the repository: `rev-parse` and `diff` print top-level paths.
  const prefix = repo.stdout.toString('utf8').trim()

  const headResult = await run(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
  if (headResult.code !== 0) {
    return { status: 'no-commits', text: '', head: null }
  }
  const head = headResult.stdout.toString('utf8').trim()

  // `HEAD:./<path>` is read relative to `root`, wherever it sits in the repository.
  const shown = await run(root, ['show', '--no-textconv', `HEAD:./${path}`])
  const shownFailure = unavailable(shown)
  if (shownFailure) {
    return shownFailure
  }
  if (shown.code === 0 || shown.failure === 'too-large') {
    return { status: 'tracked', text: blobText(shown, path), head }
  }

  // Not in HEAD: a staged rename keeps its old text; a staged new file or an untracked one has none.
  const indexed = await run(root, ['ls-files', '--error-unmatch', '--', path])
  if (indexed.code !== 0) {
    return { status: 'untracked', text: '', head }
  }
  const from = await renamedFrom(root, prefix, path, run)
  if (from !== null && from.startsWith(prefix)) {
    const basePath = from.slice(prefix.length)
    if (isSecretFile(basePath)) {
      throw new BaseRefused('Secret and key files are not read.')
    }
    const old = await run(root, ['show', '--no-textconv', `HEAD:./${basePath}`])
    if (old.code === 0 || old.failure === 'too-large') {
      return { status: 'renamed', text: blobText(old, basePath), head, basePath }
    }
  }
  return { status: 'added', text: '', head }
}

/** The commit HEAD names in `root`, or null (no repository, no commits, git missing). */
export async function readHead(root, { run = runGit } = {}) {
  const result = await run(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
  return result.code === 0 ? result.stdout.toString('utf8').trim() : null
}
