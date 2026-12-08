// Records how Orca's own diff view diffs the generated cases, into orca-1.4.295.json. Not a test:
// run it by hand when Orca's Monaco changes. It loads Orca's editor worker (Orca.app, not
// bundled here) in Node and asks it `$computeDiff` as Orca's DiffEditor does: the "advanced"
// algorithm, whitespace at line ends ignored, 5 s, no moves.
//   node tests/fixtures/diff/record-orca-diff.mjs [path/to/editor.worker-*.js]
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { generatedCases } from '../../diff-cases.mjs'

const assets = '/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/renderer/assets'
const worker = process.argv[2] ?? join(assets, readdirSync(assets).find((name) => /^editor\.worker-.*\.js$/.test(name)))
const sent = []
globalThis.self = globalThis
globalThis.addEventListener ??= () => {}
globalThis.removeEventListener ??= () => {}
globalThis.postMessage = (message) => sent.push(message)
await import(pathToFileURL(worker).href)
self.onmessage()
let req = 0
const pending = new Map()
const call = async (method, args) => {
  const id = String(++req)
  const answer = new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
  globalThis.onmessage({ data: { vsWorker: 1, req: id, channel: 'default', method, args, type: 0 } })
  for (let i = 0; i < 1000 && pending.has(id); i++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (const message of sent.splice(0)) {
      const waiting = pending.get(message.seq)
      if (message.type === 1 && waiting) {
        pending.delete(message.seq)
        message.err ? waiting.reject(message.err) : waiting.resolve(message.res)
      }
    }
  }
  return answer
}
await call('$initialize', [1])
const expected = []
for (const [index, [before, after]] of generatedCases().entries()) {
  const [a, b] = [`inmemory://before/${index}`, `inmemory://after/${index}`]
  await call('$acceptNewModel', [{ url: a, versionId: 1, lines: before.split('\n'), EOL: '\n' }])
  await call('$acceptNewModel', [{ url: b, versionId: 1, lines: after.split('\n'), EOL: '\n' }])
  const diff = await call('$computeDiff', [a, b, { ignoreTrimWhitespace: true, maxComputationTimeMs: 5000, computeMoves: false }, 'advanced'])
  // [originalStart, originalEndExclusive, modifiedStart, modifiedEndExclusive] per change.
  expected.push(diff.changes.map((change) => change.slice(0, 4)))
}
writeFileSync(new URL('./orca-1.4.295.json', import.meta.url), JSON.stringify({ worker: worker.split('/').pop(), options: { diffAlgorithm: 'advanced', ignoreTrimWhitespace: true, maxComputationTimeMs: 5000, computeMoves: false }, expected }) + '\n')
console.log(`recorded ${expected.length} cases from ${worker.split('/').pop()}`)
