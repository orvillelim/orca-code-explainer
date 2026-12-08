import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { BASE_MAX_BYTES, BaseRefused, checkRelativePath, readFileBase, readHead } from '../worker/git-base.mjs'

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    stdio: 'pipe'
  }).toString()

/** A throwaway folder, removed after the test; `init` makes it a repository. */
async function folder(t, { init = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'code-explainer-git-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  if (init) {
    git(root, 'init', '-q', '-b', 'main')
  }
  return root
}

async function commitFile(root, path, text) {
  await mkdir(join(root, path, '..'), { recursive: true })
  await writeFile(join(root, path), text)
  git(root, 'add', '--', path)
  git(root, 'commit', '-q', '-m', `add ${path}`)
}

test('a tracked, edited file gives its committed text and the HEAD commit', async (t) => {
  const root = await folder(t)
  await commitFile(root, 'src/app.py', 'print("one")\n')
  await writeFile(join(root, 'src/app.py'), 'print("two")\n')
  const base = await readFileBase(root, 'src/app.py')
  assert.equal(base.status, 'tracked')
  assert.equal(base.text, 'print("one")\n')
  assert.equal(base.head, git(root, 'rev-parse', 'HEAD').trim())
  assert.equal(await readHead(root), base.head)
})

test('paths with spaces and non-ASCII characters are read as written', async (t) => {
  const root = await folder(t)
  await commitFile(root, 'dir with space/naïve café.go', 'package main\n')
  const base = await readFileBase(root, 'dir with space/naïve café.go')
  assert.deepEqual([base.status, base.text], ['tracked', 'package main\n'])
})

test('an untracked file and a staged new file have no committed text', async (t) => {
  const root = await folder(t)
  await commitFile(root, 'a.ts', 'export {}\n')
  await writeFile(join(root, 'new.ts'), 'const x = 1\n')
  assert.deepEqual(await readFileBase(root, 'new.ts'), {
    status: 'untracked', text: '', head: git(root, 'rev-parse', 'HEAD').trim()
  })
  git(root, 'add', 'new.ts')
  assert.equal((await readFileBase(root, 'new.ts')).status, 'added')
})

test('a repository with no commits says so', async (t) => {
  const root = await folder(t)
  await writeFile(join(root, 'a.rs'), 'fn main() {}\n')
  assert.deepEqual(await readFileBase(root, 'a.rs'), { status: 'no-commits', text: '', head: null })
  assert.equal(await readHead(root), null)
})

test('a plain folder is not-git, with a reason and no error', async (t) => {
  const root = await folder(t, { init: false })
  await writeFile(join(root, 'a.py'), 'x = 1\n')
  const base = await readFileBase(root, 'a.py')
  assert.equal(base.status, 'not-git')
  assert.match(base.reason, /not a Git repository/)
})

test('a staged rename compares with the old file', async (t) => {
  const root = await folder(t)
  await commitFile(root, 'old_name.py', 'def f():\n    return 1\n')
  git(root, 'mv', 'old_name.py', 'new_name.py')
  await writeFile(join(root, 'new_name.py'), 'def f():\n    return 2\n')
  const base = await readFileBase(root, 'new_name.py')
  assert.deepEqual(base, {
    status: 'renamed',
    text: 'def f():\n    return 1\n',
    head: git(root, 'rev-parse', 'HEAD').trim(),
    basePath: 'old_name.py'
  })
})

test('a project folder inside a larger repository reads paths relative to itself', async (t) => {
  const root = await folder(t)
  await commitFile(root, 'packages/app/main.go', 'package main\n')
  const base = await readFileBase(join(root, 'packages/app'), 'main.go')
  assert.deepEqual([base.status, base.text], ['tracked', 'package main\n'])
  // A rename inside the subfolder gives the old path relative to that folder too.
  git(join(root, 'packages/app'), 'mv', 'main.go', 'cmd.go')
  const renamed = await readFileBase(join(root, 'packages/app'), 'cmd.go')
  assert.deepEqual([renamed.status, renamed.basePath], ['renamed', 'main.go'])
})

test('secret files, absolute paths and paths with .. are refused with a reason', async (t) => {
  const root = await folder(t)
  await commitFile(root, 'config/.env', 'TOKEN=1\n')
  for (const [path, reason] of [
    ['config/.env', /Secret and key files/],
    ['.env.local', /Secret and key files/],
    ['certs/server.pem', /Secret and key files/],
    ['../outside.py', /inside the project folder/],
    ['src/../../outside.py', /inside the project folder/],
    ['/etc/passwd', /relative to the project folder/],
    ['', /required/]
  ]) {
    await assert.rejects(readFileBase(root, path), (error) => error instanceof BaseRefused && reason.test(error.message), path)
  }
  assert.equal(checkRelativePath('./src\\a.ts'), 'src/a.ts')
})

test('a symlink that leaves the project is refused', async (t) => {
  const root = await folder(t)
  const outside = await folder(t, { init: false })
  await writeFile(join(outside, 'secret.py'), 'x = 1\n')
  execFileSync('ln', ['-s', join(outside, 'secret.py'), join(root, 'link.py')])
  await assert.rejects(readFileBase(root, 'link.py'), /outside this project/)
})

test('a binary file and a file over the read limit are refused', async (t) => {
  const root = await folder(t)
  await commitFile(root, 'image.dat', Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02]))
  await assert.rejects(readFileBase(root, 'image.dat'), (error) => error instanceof BaseRefused && /binary/.test(error.message))
  await commitFile(root, 'big.js', 'x'.repeat(BASE_MAX_BYTES + 10))
  await assert.rejects(readFileBase(root, 'big.js'), (error) => error instanceof BaseRefused && /over 512 KiB/.test(error.message))
})

test('git missing or stuck makes the file unavailable, not an error', async (t) => {
  const root = await folder(t)
  await commitFile(root, 'a.py', 'x = 1\n')
  const missing = async () => ({ code: null, stdout: Buffer.alloc(0), stderr: '', spawnError: 'ENOENT' })
  assert.deepEqual(await readFileBase(root, 'a.py', { run: missing }), {
    status: 'unavailable', text: '', head: null, reason: 'Git is not installed or not on PATH.'
  })
  const stuck = async () => ({ code: null, stdout: Buffer.alloc(0), stderr: '', failure: 'timeout' })
  assert.match((await readFileBase(root, 'a.py', { run: stuck })).reason, /too long/)
})

test('only read-only git commands run, never through a shell, with paths after -- or ./', async (t) => {
  const root = await folder(t)
  await commitFile(root, 'a.py', 'x = 1\n')
  git(root, 'mv', 'a.py', 'b.py')
  const calls = []
  const { runGit } = await import('../worker/git-base.mjs')
  await readFileBase(root, 'b.py', { run: (cwd, args, options) => { calls.push(args); return runGit(cwd, args, options) } })
  const commands = new Set(calls.map((args) => args[0]))
  assert.deepEqual([...commands].sort(), ['diff', 'ls-files', 'rev-parse', 'show'])
  for (const args of calls.filter((args) => args[0] === 'show')) {
    assert.match(args.at(-1), /^HEAD:\.\//)
  }
  assert.ok(calls.find((args) => args[0] === 'ls-files').includes('--'))
  // A path that looks like an option is still a path.
  await writeFile(join(root, '--output=x.py'), 'y = 2\n')
  assert.equal((await readFileBase(root, '--output=x.py')).status, 'untracked')
})
