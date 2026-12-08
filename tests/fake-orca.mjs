#!/usr/bin/env node
// Stands in for Orca's CLI in tests. FAKE_ORCA_MODE picks how it answers; FAKE_ORCA_LOG, when set,
// gets one line per call with its arguments.
import { appendFileSync, readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const mode = process.env.FAKE_ORCA_MODE ?? 'ok'
if (process.env.FAKE_ORCA_LOG) {
  appendFileSync(process.env.FAKE_ORCA_LOG, `${JSON.stringify(args)}\n`)
}
const print = (value) => process.stdout.write(JSON.stringify(value))
const is = (...words) => words.every((word, i) => args[i] === word)

if (mode === 'hang') {
  setTimeout(() => undefined, 60_000)
} else if (mode === 'garbage') {
  process.stderr.write('orca: something went wrong\n')
  process.exitCode = 1
} else if (is('plugin', 'list')) {
  process.stdout.write(readFileSync(new URL('./fixtures/plugin-list.json', import.meta.url), 'utf8'))
} else if (is('plugin', 'open')) {
  if (mode === 'refuse') {
    print({ ok: false, error: { code: 'no_workspace', message: 'No workspace is showing.' } })
    process.exitCode = 1
  } else if (args[2] === 'stale.code-explainer') {
    print({ ok: false, error: { code: 'plugin_not_found', message: `No plugin ${args[2]}` } })
    process.exitCode = 1
  } else {
    print({ ok: true, result: { pluginKey: args[2], panel: args[args.indexOf('--panel') + 1] } })
  }
} else {
  print({ ok: false, error: { code: 'unknown_command', message: args.join(' ') } })
  process.exitCode = 1
}
