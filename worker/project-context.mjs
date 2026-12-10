// Ported from the built-in explainer's project-context.ts.
import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { EXPLAIN_MODES } from '../src/explain-modes.mjs'
import { splitLines } from '../src/shared/change-highlight/split-lines.mjs'

const INSTRUCTIONS_MAX_CHARS = 128_000
/** How much old and new text one change request carries, over all its blocks. */
const CHANGE_TEXT_MAX = 48 * 1024
const IMPORT_DEPTH_MAX = 8

/**
 * The request for one menu action: its instructions, then where the code is and the code itself.
 * @param {import('../src/models/protocol').ExplainSelection} selection
 * @param {import('../src/explain-modes.mjs').ExplainMode} mode
 */
export function formatExplanationRequest(selection, mode) {
  const lines =
    selection.startLine === selection.endLine
      ? `line ${selection.startLine}`
      : `lines ${selection.startLine}–${selection.endLine}`
  return [
    EXPLAIN_MODES[mode].prompt,
    selection.relativePath
      ? `Selected code: ${selection.relativePath}, ${lines}.`
      : `Selected code: ${lines} of an editor file whose path is unknown (new or unsaved); search the project if you need its context.`,
    selection.trimmed
      ? 'The selection was cut to fit; ask for the rest with read_project_file.'
      : '',
    `Exact selection (${selection.languageId}):\n${selection.text}`,
    `Surrounding editor snapshot, from line ${selection.surroundingStartLine}:\n${selection.surrounding}`
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * Each block with its old lines cut from `baseText` (the committed text), and its new text, both
 * within a shared budget; `trimmed` marks a block cut to fit, here or by the editor.
 * @param {string} baseText
 * @param {{ oldStart: number, oldLines: number, newStart: number, newLines: number, newText: string, trimmed?: boolean }[]} blocks
 */
export function withOldLines(baseText, blocks) {
  const oldLines = splitLines(baseText)
  let oldBudget = CHANGE_TEXT_MAX
  let newBudget = CHANGE_TEXT_MAX
  return blocks.map((block) => {
    const full = oldLines.slice(Math.max(0, block.oldStart - 1), block.oldStart - 1 + block.oldLines).join('\n')
    const oldText = full.slice(0, oldBudget)
    const newText = block.newText.slice(0, newBudget)
    oldBudget -= oldText.length
    newBudget -= newText.length
    return {
      oldStart: block.oldStart,
      oldLines: block.oldLines,
      newStart: block.newStart,
      newLines: block.newLines,
      oldText,
      newText,
      trimmed:
        block.trimmed === true ||
        oldText.length < full.length ||
        newText.length < block.newText.length
    }
  })
}

/** `lines 3–5` or `line 3`, for a 1-based start and a count. */
function lineSpan(start, count) {
  return count <= 1 ? `line ${start}` : `lines ${start}–${start + count - 1}`
}

/** One changed block in words: where it is now and where it was at the last commit. */
function describeBlock(block, index, total) {
  const name = total > 1 ? `Change ${index + 1} of ${total}` : 'The change'
  if (block.newLines === 0) {
    const where = block.newStart === 0 ? 'before line 1' : `after line ${block.newStart}`
    return `${name}: ${lineSpan(block.oldStart, block.oldLines)} of the last commit were removed; they stood ${where} of the current file.`
  }
  if (block.oldLines === 0) {
    return `${name}: ${lineSpan(block.newStart, block.newLines)} are new since the last commit.`
  }
  return `${name}: ${lineSpan(block.newStart, block.newLines)} now; ${lineSpan(block.oldStart, block.oldLines)} at the last commit.`
}

/**
 * The request for a menu action "as a change": the mode's change instructions, where the change
 * is, each block's old lines (read from HEAD by the worker) and new lines, then the selection and
 * its surroundings as in `formatExplanationRequest`.
 * @param {import('../src/models/protocol').ExplainSelection} selection
 * @param {{ status: string, basePath?: string, omitted?: number, blocks: { oldStart: number, oldLines: number, newStart: number, newLines: number, oldText: string, newText: string, trimmed: boolean }[] }} change
 * @param {import('../src/explain-modes.mjs').ExplainMode} mode
 */
export function formatChangeRequest(selection, change, mode) {
  const lines =
    selection.startLine === selection.endLine
      ? `line ${selection.startLine}`
      : `lines ${selection.startLine}–${selection.endLine}`
  const path = selection.relativePath ?? 'an editor file whose path is unknown'
  const origin =
    change.status === 'renamed' && change.basePath
      ? ` The file was renamed from ${change.basePath} (staged), so "before" is that file at the last commit.`
      : change.status === 'untracked' || change.status === 'added' || change.status === 'no-commits'
        ? ' The file is new since the last commit, so every line is added.'
        : ''
  const fence = (text) => '```' + selection.languageId + '\n' + text + '\n```'
  const blocks = change.blocks.map((block, index) =>
    [
      describeBlock(block, index, change.blocks.length),
      block.oldLines > 0 ? `Before (last commit):\n${fence(block.oldText)}` : '',
      block.newLines > 0 ? `After (now):\n${fence(block.newText)}` : '',
      block.trimmed ? 'This block was cut to fit; read the rest with read_project_file.' : ''
    ]
      .filter(Boolean)
      .join('\n')
  )
  return [
    EXPLAIN_MODES[mode].changePrompt,
    `Changed code: ${path}, ${lines}, compared with the last commit (HEAD).${origin} Line numbers "now" are the file as it is in the editor, unsaved edits included.`,
    ...blocks,
    change.omitted > 0
      ? `The selection touches ${change.omitted} more changed ${change.omitted === 1 ? 'block' : 'blocks'} after these, left out to keep the request small; read the file with read_project_file if they matter.`
      : '',
    selection.trimmed
      ? 'The selection was cut to fit; ask for the rest with read_project_file.'
      : '',
    `Exact selection (${selection.languageId}):\n${selection.text}`,
    `Surrounding editor snapshot, from line ${selection.surroundingStartLine}:\n${selection.surrounding}`
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** A workspace-relative path, or null when it would leave the workspace. */
function insideWorkspace(path) {
  const normalized = posix.normalize(path.replace(/\\/g, '/')).replace(/^\.\//, '')
  return normalized === '.' ||
    normalized.startsWith('../') ||
    normalized === '..' ||
    posix.isAbsolute(normalized)
    ? null
    : normalized
}

/**
 * The instruction files that apply to `relativePath`, root first: the provider's own file
 * (`CLAUDE.md`, or `AGENTS.override.md` / `AGENTS.md` for Codex), the other name at the root as a
 * fallback, and Claude's `@imports` inside the workspace.
 * @param {(path: string) => Promise<string | null>} read the file's text, or null when missing
 */
export async function loadExplainerContext(read, provider, relativePath) {
  const documents = new Map()
  const load = async (path, depth = 0) => {
    const inside = insideWorkspace(path)
    if (!inside || depth > IMPORT_DEPTH_MAX) {
      return false
    }
    if (documents.has(inside)) {
      return true
    }
    const content = await read(inside)
    if (content === null) {
      return false
    }
    if (content.length > INSTRUCTIONS_MAX_CHARS) {
      throw new Error(`Project instructions are too large: ${inside}`)
    }
    documents.set(inside, content)
    if (provider === 'claude') {
      for (const match of content.matchAll(/(?:^|\s)@([^\s`]+\.md)\b/gm)) {
        await load(posix.join(posix.dirname(inside), match[1]), depth + 1)
      }
    }
    return true
  }
  const preferred = provider === 'claude' ? 'CLAUDE.md' : 'AGENTS.md'
  const other = provider === 'claude' ? 'AGENTS.md' : 'CLAUDE.md'
  const loadDirectory = async (directory, fallback) => {
    if (provider === 'codex' && (await load(posix.join(directory, 'AGENTS.override.md')))) {
      return
    }
    if (!(await load(posix.join(directory, preferred))) && fallback) {
      await load(posix.join(directory, other))
    }
  }
  await loadDirectory('', true)
  const parts = posix
    .dirname(relativePath.replace(/\\/g, '/'))
    .split('/')
    .filter((part) => part && part !== '.')
  let current = ''
  for (const part of parts) {
    current = posix.join(current, part)
    await loadDirectory(current, false)
  }
  return [...documents].map(([path, content]) => ({
    path,
    content,
    hash: createHash('sha256').update(content).digest('hex')
  }))
}

/**
 * The prompt for one turn: instruction files that are new or changed since the last turn, then
 * the question. Ported unchanged in behaviour.
 */
export function prepareExplainerPrompt(documents, previous, text) {
  const hashes = Object.fromEntries(documents.map((doc) => [doc.path, doc.hash]))
  const changed = documents.filter((doc) => previous.hashes[doc.path] !== doc.hash)
  const removed = Object.keys(previous.hashes).filter((path) => !(path in hashes))
  const prompt = [
    previous.initialized
      ? ''
      : 'Initialize this dedicated project explanation conversation. Retain the following project context for subsequent questions.',
    changed.map((doc) => `Project instructions: ${doc.path}\n${doc.content}`).join('\n\n'),
    removed.length ? `These instruction files no longer apply: ${removed.join(', ')}.` : '',
    text
  ]
    .filter(Boolean)
    .join('\n\n')
  return { prompt, hashes, files: documents.map((doc) => doc.path) }
}
