import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** The files `entry` imports, followed through relative imports, and the bare ones (packages). */
async function importsOf(entry) {
  const seen = new Set()
  const bare = []
  const visit = async (file) => {
    if (seen.has(file)) return
    seen.add(file)
    const source = await readFile(file, 'utf8')
    for (const [, from, bareImport] of source.matchAll(/^\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm)) {
      const specifier = from ?? bareImport
      if (!specifier) continue
      if (specifier.startsWith('.')) await visit(resolve(dirname(file), specifier))
      else if (!specifier.startsWith('node:')) bare.push(`${file.slice(root.length + 1)}: ${specifier}`)
    }
  }
  await visit(resolve(root, entry))
  return { seen, bare }
}

test('the worker imports no npm package: the installed plugin has no node_modules', async () => {
  const { seen, bare } = await importsOf('worker/main.mjs')
  assert.ok(seen.size > 5, `followed ${seen.size} files`)
  assert.ok(seen.has(resolve(root, 'src/shared/change-highlight/split-lines.mjs')))
  assert.deepEqual(bare, [])
})

test('the line diff imports only relative files: Orca loads tests and workers without a bundler', async () => {
  const { seen, bare } = await importsOf('src/shared/change-highlight/line-diff.mjs')
  assert.ok([...seen].some((file) => file.endsWith('defaultLinesDiffComputer.js')))
  assert.deepEqual(bare, [])
})
