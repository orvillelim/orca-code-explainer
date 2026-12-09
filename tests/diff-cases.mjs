// Generated edits of code-like files, shared by line-diff.test.mjs and the script that records
// Orca's own diff of them (tests/fixtures/diff/record-orca-diff.mjs).

/** `count` cases `[before, after]`, the same ones on every run (a small seeded PRNG). */
export function generatedCases(count = 120) {
  let seed = 20261208
  const random = (n) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
    return (seed >>> 8) % n
  }
  // Few distinct lines, so braces, blanks and repeats make the alignment ambiguous; two lines
  // differ only in indentation, which Orca's diff ignores.
  const vocabulary = ['}', '', '  return x', '    return x', 'function f() {', '  if (x) {', '  }', '// note', 'const a = 1', '    y++', 'export {}']
  const file = (length) => Array.from({ length }, () => vocabulary[random(vocabulary.length)])
  const cases = []
  for (let round = 0; round < count; round++) {
    const before = file(5 + random(60))
    const after = [...before]
    for (let edits = 1 + random(6); edits > 0; edits--) {
      const at = random(after.length + 1)
      const kind = random(3)
      if (kind === 0) after.splice(at, 0, ...file(1 + random(5)))
      else if (kind === 1) after.splice(at, 1 + random(4))
      else after.splice(at, 1 + random(3), ...file(1 + random(3)))
    }
    cases.push([before.join('\n') + '\n', after.join('\n') + '\n'])
  }
  return cases
}
