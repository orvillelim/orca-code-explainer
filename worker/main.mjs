// Code Explainer worker: one conversation per workspace, explained by the Claude Code or Codex CLI,
// whose only tools read that project folder (read-only, inside the folder, secrets excluded).
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { agentDirectory, agentOptions, runAgentTurn } from './agent-cli.mjs'
import {
  formatChangeRequest,
  formatExplanationRequest,
  loadExplainerContext,
  withOldLines,
  prepareExplainerPrompt
} from './project-context.mjs'
import { BaseRefused, readFileBase, repositoryFiles } from './git-base.mjs'
import { createPanelRevealer } from './orca-cli.mjs'
import { fileHasText, locateFile, projectFile, readProjectText } from './project-reader.mjs'
import { createWorkspaceMcp } from './workspace-mcp.mjs'
import { EXPLAIN_MODES, isExplainMode } from '../src/explain-modes.mjs'
import { contextKey } from '../src/workspace-change-listener.mjs'
import { fingerprintText } from '../src/text-fingerprint.mjs'

const MANIFEST = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'))
/** The sidebar tab that shows the conversation. */
const PANEL_ID = 'explain'
/** How long a lookup may keep searching other workspaces after the focused one. */
const LOCATE_BUDGET_MS = 5000
/** The file types the plugin's editors open: only these can be the file shown in one. */
const EDITOR_EXTENSIONS = new Set(
  MANIFEST.contributes.customEditors.flatMap((editor) =>
    editor.extensions.map((extension) => extension.toLowerCase())
  )
)
/** Where each text was last found, so a reopened file needs no search. */
const LOCATIONS_KEY = 'locations'
const LOCATIONS_KEPT = 400

/**
 * The rows that could be the focused workspace. Orca 1.4.256 (host API 1.5) names it only by
 * display name and branch, which several can share (every checkout of `main`); newer hosts also
 * give its id.
 */
function focusCandidates(workspaces, context) {
  if (!context) {
    return []
  }
  const byId = context.workspaceId && workspaces.find((row) => row.id === context.workspaceId)
  return byId
    ? [byId]
    : workspaces.filter(
        (row) => row.name === context.displayName && (row.branch ?? '') === (context.branch ?? '')
      )
}

/** Searches `workspaces` at once; the first to find the text wins and stops the others. */
async function firstMatch(workspaces, fingerprint) {
  if (workspaces.length === 0) {
    return null
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), LOCATE_BUDGET_MS)
  try {
    return await new Promise((resolve) => {
      let pending = workspaces.length
      for (const workspace of workspaces) {
        locateFile(workspace.path, fingerprint, controller.signal, EDITOR_EXTENSIONS, {
          listFiles: repositoryFiles
        })
          .then((paths) => {
            if (paths.length > 0 && !controller.signal.aborted) {
              controller.abort()
              resolve({ workspace, paths })
            }
          })
          .catch(() => undefined)
          .finally(() => {
            pending -= 1
            if (pending === 0) {
              resolve(null)
            }
          })
      }
    })
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

const POST_INTERVAL_MS = 150
const TURNS_KEPT = 30
const TURN_TEXT_MAX = 48_000
const TOOLS_KEPT = 40
const PROVIDERS = new Set(['claude', 'codex'])
/** A change explained at once: at most this many blocks. */
const MAX_CHANGE_BLOCKS = 50

/** Live agent runs and the MCP server, so `deactivate` can end them. */
const live = { runs: new Set(), mcp: null }

function hostError(code, message) {
  return Object.assign(new Error(message), { code })
}

/** `options.revealer`: tests pass a stand-in for the CLI call that shows the tab. */
export default function activate(orca, options = {}) {
  const revealer = options.revealer ?? createPanelRevealer({ id: MANIFEST.id, panel: PANEL_ID })
  const mcp = createWorkspaceMcp()
  live.mcp = mcp
  /** @type {Map<string, any>} */
  const conversations = new Map()
  const storageKey = (workspaceId) =>
    `conversation:${createHash('sha256').update(workspaceId).digest('hex').slice(0, 32)}`

  async function savedLocations() {
    const saved = await orca.storage.get(LOCATIONS_KEY).catch(() => null)
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}
  }

  // Keyed `<workspace id>-<text hash>`: the same file in two worktrees is two entries, and a
  // workspace's entries share its prefix. The hash is base 36, so the last `-` starts it.
  const locationKey = (workspaceId, hash) => `${workspaceId}-${hash}`
  const keyWorkspace = (key) => key.slice(0, Math.max(0, key.lastIndexOf('-')))

  /** Where this text was found before in `workspaces`: workspace id → `{ relativePath, alsoMatches }`. */
  async function rememberedPlaces(workspaces, hash) {
    const locations = await savedLocations()
    const places = new Map()
    for (const workspace of workspaces) {
      const place = locations[locationKey(workspace.id, hash)]
      if (typeof place?.relativePath === 'string') {
        places.set(workspace.id, {
          relativePath: place.relativePath,
          alsoMatches: Array.isArray(place.alsoMatches) ? place.alsoMatches : []
        })
      }
    }
    return places
  }

  /** Drops the locations of workspaces Orca no longer lists. */
  async function forgetRemovedWorkspaces() {
    const { workspaces, truncated } = await orca.host.call('workspace.list', {})
    // A cut-off list would drop the workspaces past its end.
    if (truncated) {
      return
    }
    const listed = new Set(workspaces.map((workspace) => workspace.id))
    const locations = await savedLocations()
    const stale = Object.keys(locations).filter((key) => !listed.has(keyWorkspace(key)))
    if (stale.length === 0) {
      return
    }
    for (const key of stale) {
      delete locations[key]
    }
    await orca.storage.set(LOCATIONS_KEY, locations)
  }
  // Why compare with the list: the event names the workspace by Orca's internal worktree id, not
  // the id `workspace.list` gives and the keys use. Orca sends no event for folder workspaces;
  // theirs age out under the cap.
  orca.events?.on('workspace.removed', () =>
    forgetRemovedWorkspaces().catch((error) =>
      orca.log(`could not forget a removed workspace's files: ${error.message}`)
    )
  )

  async function remember(workspaceId, hash, place) {
    const locations = await savedLocations()
    const key = locationKey(workspaceId, hash)
    // Why delete first: a key set again moves to the end, so the newest survive the cap.
    delete locations[key]
    locations[key] = place
    const keys = Object.keys(locations)
    for (const key of keys.slice(0, Math.max(0, keys.length - LOCATIONS_KEPT))) {
      delete locations[key]
    }
    await orca.storage
      .set(LOCATIONS_KEY, locations)
      .catch((error) => orca.log(`could not remember where a file is: ${error.message}`))
  }

  async function defaultProvider() {
    const provider = await orca.settings.get('provider').catch(() => null)
    return PROVIDERS.has(provider) ? provider : 'claude'
  }

  async function conversation(workspaceId) {
    let current = conversations.get(workspaceId)
    if (!current) {
      const saved = await orca.storage.get(storageKey(workspaceId)).catch(() => null)
      current = {
        workspaceId,
        provider: PROVIDERS.has(saved?.provider) ? saved.provider : await defaultProvider(),
        agentSessionId: typeof saved?.agentSessionId === 'string' ? saved.agentSessionId : null,
        started: saved?.started === true,
        hashes: saved?.hashes && typeof saved.hashes === 'object' ? saved.hashes : {},
        instructionFiles: Array.isArray(saved?.instructionFiles) ? saved.instructionFiles : [],
        turns: Array.isArray(saved?.turns) ? saved.turns : [],
        error: null,
        run: null,
        // Bumped by reset, so a turn from before it cannot write into the new conversation.
        generation: 0,
        postTimer: null
      }
      conversations.set(workspaceId, current)
    }
    return current
  }

  function snapshot(current) {
    return {
      workspaceId: current.workspaceId,
      provider: current.provider,
      busy: current.run !== null,
      error: current.error,
      instructionFiles: current.instructionFiles,
      turns: current.turns.slice(-TURNS_KEPT).map((turn) => ({
        ...turn,
        text:
          turn.text.length > TURN_TEXT_MAX
            ? `${turn.text.slice(0, TURN_TEXT_MAX)}\n\n…`
            : turn.text,
        tools: turn.tools.slice(-TOOLS_KEPT)
      }))
    }
  }

  function post(current, now = false) {
    const send = () => {
      current.postTimer = null
      orca.panels.post('conversation', snapshot(current))
    }
    if (now) {
      clearTimeout(current.postTimer)
      send()
    } else if (!current.postTimer) {
      current.postTimer = setTimeout(send, POST_INTERVAL_MS)
    }
  }

  async function save(current) {
    await orca.storage
      .set(storageKey(current.workspaceId), {
        provider: current.provider,
        agentSessionId: current.agentSessionId,
        started: current.started,
        hashes: current.hashes,
        instructionFiles: current.instructionFiles,
        turns: snapshot(current).turns.filter((turn) => turn.status !== 'streaming')
      })
      .catch((error) => orca.log(`could not save the conversation: ${error.message}`))
  }

  /** Workspaces on this computer, as `workspace.list` gives them: other hosts' folders are not here. */
  async function localWorkspaces() {
    const { workspaces } = await orca.host.call('workspace.list', {})
    return workspaces.filter((workspace) => !workspace.hostId || workspace.hostId === 'local')
  }

  /** The workspace's folder; the file, when named, must resolve inside it. */
  async function requireWorkspaceRoot(workspaceId, relativePath) {
    const row = (await localWorkspaces()).find((workspace) => workspace.id === workspaceId)
    if (!row) {
      throw hostError(
        'unavailable',
        'Code Explainer reads projects on this computer only, and Orca does not list this one here.'
      )
    }
    if (relativePath) {
      try {
        await projectFile(row.path, relativePath)
      } catch (error) {
        // A file deleted or renamed since it was found is still explained from the buffer.
        if (error?.code !== 'ENOENT') {
          throw hostError('invalid_params', 'The selected file is outside this workspace.')
        }
      }
    }
    return row.path
  }

  async function readInstruction(root, relativePath) {
    try {
      return await readProjectText(root, relativePath)
    } catch {
      return null
    }
  }

  /** `selection` and `mode`: a menu action on a selection; `shown`: the transcript's label for `text`. */
  /** `turnId`: the user turn's id, when the caller needs it before the turn is posted. */
  async function startTurn(current, text, { selection, mode, shown, turnId } = {}) {
    if (current.run) {
      throw hostError('conflict', 'The agent is still answering. Stop it or wait.')
    }
    current.error = null
    const userTurn = {
      id: turnId ?? randomUUID(),
      role: 'user',
      text: selection
        ? `${EXPLAIN_MODES[mode ?? 'overview'].label} · ${selection.relativePath ?? 'the selection'}${selection.change ? ' (change)' : ''}`
        : (shown ?? text),
      status: 'done',
      tools: [],
      ...(selection
        ? {
            selection: {
              relativePath: selection.relativePath ?? 'unsaved file',
              startLine: selection.startLine,
              endLine: selection.endLine,
              ...(selection.change ? { change: true } : {})
            },
            mode: mode ?? 'overview'
          }
        : {})
    }
    const answer = { id: randomUUID(), role: 'assistant', text: '', status: 'streaming', tools: [] }
    current.turns.push(userTurn, answer)
    const handle = { stop: () => undefined, cancelled: false }
    current.run = handle
    // Why captured: New conversation or another agent may reset `current` while this turn runs.
    const { provider, generation } = current
    const stale = () => current.generation !== generation
    post(current, true)

    const fail = (message) => {
      answer.status = 'error'
      answer.text = answer.text || message
      if (!stale()) {
        current.error = message
      }
    }
    try {
      const root = await requireWorkspaceRoot(current.workspaceId)
      const documents = await loadExplainerContext(
        (path) => readInstruction(root, path),
        provider,
        selection?.relativePath ?? ''
      )
      const prepared = prepareExplainerPrompt(
        documents,
        { hashes: current.hashes, initialized: current.started },
        text
      )
      const resume = current.started && current.agentSessionId !== null
      const sessionId = resume ? current.agentSessionId : provider === 'claude' ? randomUUID() : null
      // Read per question, so a changed setting applies from the next one.
      const options = agentOptions(provider, {
        model: await orca.settings.get(`${provider}Model`).catch(() => ''),
        effort: await orca.settings.get(`${provider}Effort`).catch(() => 'default')
      })
      if (stale() || handle.cancelled) {
        answer.status = 'cancelled'
        return
      }
      const binding = await mcp.bind(root, (summary) => {
        answer.tools.push(summary)
        post(current)
      })
      const cwd = agentDirectory(
        createHash('sha256').update(current.workspaceId).digest('hex').slice(0, 24)
      )
      let paragraphs = 0
      const codexMessages = new Map()
      await new Promise((resolve) => {
        const run = runAgentTurn(
          {
            provider,
            prompt: prepared.prompt,
            sessionId,
            resume,
            cwd,
            mcp: binding,
            ...options
          },
          {
            onSession: (id) => {
              if (!stale()) {
                current.agentSessionId = id
              }
            },
            onParagraph: () => {
              if (paragraphs++ > 0 && answer.text && !answer.text.endsWith('\n\n')) {
                answer.text += '\n\n'
              }
            },
            onDelta: (delta) => {
              answer.text += delta
              post(current)
            },
            onMessage: (id, message) => {
              codexMessages.set(id, message)
              answer.text = [...codexMessages.values()].join('\n\n')
              post(current)
            },
            onFinal: (final) => {
              if (!answer.text && final) {
                answer.text = final
              }
              answer.status = 'done'
              if (!stale()) {
                current.started = true
                current.hashes = prepared.hashes
                current.instructionFiles = prepared.files
              }
            },
            onError: (message) => fail(message),
            onExit: (code, stderr) => {
              live.runs.delete(run)
              binding.release()
              if (handle.cancelled) {
                answer.status = 'cancelled'
              } else if (answer.status === 'streaming') {
                fail(stderr || `The agent exited with code ${code}.`)
              }
              resolve()
            }
          }
        )
        live.runs.add(run)
        handle.stop = () => run.stop()
        // Stopped while it was still starting up.
        if (handle.cancelled) {
          run.stop()
        }
      })
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error))
    } finally {
      // A reset already cleared this run, and a newer turn may be running.
      if (current.run === handle) {
        current.run = null
      }
      if (!stale()) {
        post(current, true)
        await save(current)
      }
    }
  }

  function begin(current, text, details) {
    if (current.run) {
      throw hostError('conflict', 'The agent is still answering. Stop it or wait.')
    }
    // Why not awaited: a turn outlives the 120 s request limit; progress arrives as posts.
    void startTurn(current, text, details).catch((error) =>
      orca.log(`turn failed: ${error.message}`)
    )
    return { started: true }
  }

  // Orca gives a plugin editor its text but not its path: find the file by content, in the focused
  // workspace first, then in the other workspaces on this computer.
  orca.panels.handle('locate', async (input) => {
    const fingerprint = input?.fingerprint
    if (
      typeof fingerprint?.hash !== 'string' ||
      !Number.isInteger(fingerprint.length) ||
      !Number.isInteger(fingerprint.lines)
    ) {
      throw hostError('invalid_params', 'A text fingerprint is required.')
    }
    const started = Date.now()
    const located = await locateText(fingerprint)
    // One line per editor opened: which file it is, or that it was not found (no marks then).
    orca.log(
      located.relativePath
        ? `locate: ${located.relativePath} in ${located.workspaceId} (${Date.now() - started} ms)`
        : `locate: not found (${located.searched} workspaces, ${Date.now() - started} ms)`
    )
    return { workspaceId: located.workspaceId, relativePath: located.relativePath, alsoMatches: located.alsoMatches }
  })

  /** Where the text is: a remembered place, else a search, focused workspace first. */
  async function locateText(fingerprint) {
    const workspaces = await localWorkspaces()
    const candidates = focusCandidates(
      workspaces,
      await orca.host.call('workspace.readContext', {})
    )
    // Only a workspace Orca singles out goes first: the same file may be in several worktrees.
    const focused = candidates.length === 1 ? candidates[0] : null
    const found = (workspace, relativePath, alsoMatches) => {
      void remember(workspace.id, fingerprint.hash, { relativePath, alsoMatches })
      return { workspaceId: workspace.id, relativePath, alsoMatches }
    }
    const places = await rememberedPlaces(workspaces, fingerprint.hash)
    /** This workspace's remembered place for the text, if the file there still has it. */
    const rememberedIn = async (workspace) => {
      const place = places.get(workspace.id)
      return place && (await fileHasText(workspace.path, place.relativePath, fingerprint))
        ? place
        : null
    }

    if (focused) {
      const own = await rememberedIn(focused)
      if (own) {
        return found(focused, own.relativePath, own.alsoMatches)
      }
      // Worktrees share their layout: where the text was in another one is the first guess here.
      for (const { relativePath } of places.values()) {
        if (await fileHasText(focused.path, relativePath, fingerprint)) {
          return found(focused, relativePath, [])
        }
      }
      const paths = await locateFile(focused.path, fingerprint, undefined, EDITOR_EXTENSIONS, {
        listFiles: repositoryFiles
      })
      if (paths.length > 0) {
        return found(focused, paths[0], paths.slice(1))
      }
    }
    // The workspaces that could be the focused one come first: a file is opened from it.
    const others = workspaces.filter((row) => row !== focused)
    const likely = others.filter((row) => candidates.includes(row))
    const unlikely = others.filter((row) => !candidates.includes(row))
    for (const workspace of [...likely, ...unlikely]) {
      const place = await rememberedIn(workspace)
      if (place) {
        return found(workspace, place.relativePath, place.alsoMatches)
      }
    }
    // Searched only when no workspace has this text remembered.
    const match =
      (await firstMatch(likely, fingerprint)) ?? (await firstMatch(unlikely, fingerprint))
    if (match) {
      return found(match.workspace, match.paths[0], match.paths.slice(1))
    }
    return {
      workspaceId: candidates[0]?.id ?? null,
      relativePath: null,
      alsoMatches: [],
      searched: workspaces.length
    }
  }

  /**
   * The HEAD each repository was last compared with, by workspace and nested repository (a
   * submodule has its own), to tell editors after a commit.
   */
  const heads = new Map()
  /** Posts `headMoved` when the base's HEAD differs from the last one seen for its repository. */
  function noteHead(workspaceId, base) {
    const key = `${workspaceId}\0${base.repository ?? ''}`
    const before = heads.get(key)
    heads.set(key, base.head)
    if (before !== undefined && before !== base.head) {
      orca.panels.post('headMoved', { workspaceId, head: base.head })
    }
  }

  // The file's text at the last commit, so the editor can mark the lines changed since then.
  orca.panels.handle('fileBase', async (input) => {
    const workspaceId = input?.workspaceId
    if (typeof workspaceId !== 'string' || typeof input?.relativePath !== 'string') {
      throw hostError('invalid_params', 'workspaceId and relativePath are required.')
    }
    const { workspaces } = await orca.host.call('workspace.list', {})
    const row = workspaces.find((workspace) => workspace.id === workspaceId)
    if (!row) {
      throw hostError('unavailable', 'Orca does not list this workspace.')
    }
    if (row.hostId && row.hostId !== 'local') {
      return {
        status: 'unavailable',
        text: '',
        head: null,
        reason: 'This file is on another host (SSH or WSL): change marks need a project on this computer.'
      }
    }
    try {
      const base = await readFileBase(row.path, input.relativePath)
      if (base.status !== 'not-git' && base.status !== 'unavailable') {
        noteHead(workspaceId, base)
      }
      orca.log(
        `fileBase: ${input.relativePath} in ${row.name ?? workspaceId}: ${base.status}${base.head ? ` at ${base.head.slice(0, 7)}` : ''}${base.reason ? ` (${base.reason})` : ''}`
      )
      return base
    } catch (error) {
      orca.log(`fileBase: ${input.relativePath} in ${row.name ?? workspaceId}: refused (${error.message})`)
      if (error instanceof BaseRefused) {
        throw hostError('invalid_params', error.message)
      }
      throw error
    }
  })

  /**
   * `selection.change`, checked: the blocks the selection touches, in buffer and HEAD lines (a
   * side with lines starts at line 1 or later), how many more were left out, and the hash of the
   * committed text they were diffed against.
   */
  function checkChange(selection) {
    const { blocks, omitted = 0, baseHash } = selection.change ?? {}
    const count = (value) => Number.isSafeInteger(value) && value >= 0
    const side = (start, lines) => count(start) && count(lines) && (lines === 0 || start >= 1)
    if (
      !Array.isArray(blocks) ||
      blocks.length === 0 ||
      blocks.length > MAX_CHANGE_BLOCKS ||
      !count(omitted) ||
      typeof baseHash !== 'string' ||
      !blocks.every(
        (block) =>
          side(block?.oldStart, block?.oldLines) &&
          side(block.newStart, block.newLines) &&
          block.oldLines + block.newLines > 0 &&
          typeof block.newText === 'string' &&
          (block.trimmed === undefined || typeof block.trimmed === 'boolean')
      )
    ) {
      throw hostError('invalid_params', 'A change needs between 1 and 50 valid blocks.')
    }
    return { blocks, omitted, baseHash }
  }

  /**
   * Each block with its old lines, read from HEAD by the worker itself (renames included); null
   * when the committed text is not the one the editor diffed (a commit since the marks were drawn):
   * its line numbers would point at the wrong old lines.
   */
  async function changeBlocks(root, workspaceId, selection, change) {
    let base = { status: 'untracked', text: '', head: null }
    if (selection.relativePath) {
      try {
        base = await readFileBase(root, selection.relativePath)
      } catch (error) {
        throw hostError('invalid_params', `Could not read the last commit's version: ${error.message}`)
      }
    }
    if (base.status === 'not-git' || base.status === 'unavailable') {
      throw hostError('unavailable', `Could not read the last commit's version: ${base.reason}`)
    }
    noteHead(workspaceId, base)
    if (fingerprintText(base.text).hash !== change.baseHash) {
      return null
    }
    return {
      status: base.status,
      basePath: base.status === 'renamed' ? base.basePath : undefined,
      omitted: change.omitted,
      blocks: withOldLines(base.text, change.blocks)
    }
  }

  /**
   * The conversation the last explain went to, and the focused workspace (as `contextKey`) when it
   * did. The tab shows it, not Orca's focused workspace, until the focus moves: the file the
   * editor explained can be in another workspace than the focused one (`locate`'s fallbacks).
   */
  let explained = null

  orca.panels.handle('explain', async (input) => {
    const selection = input?.selection
    if (
      !selection ||
      typeof selection.workspaceId !== 'string' ||
      typeof selection.text !== 'string'
    ) {
      throw hostError('invalid_params', 'A selection is required.')
    }
    const mode = isExplainMode(input.mode) ? input.mode : 'overview'
    const requestId = typeof input.requestId === 'string' ? input.requestId.slice(0, 64) : undefined
    const { workspaceId } = selection
    const root = await requireWorkspaceRoot(workspaceId, selection.relativePath)
    const change = selection.change === undefined ? null : checkChange(selection)
    const blocks = change ? await changeBlocks(root, workspaceId, selection, change) : null
    if (change && blocks === null) {
      // Not an error: the editor reads the committed text again and redraws its marks.
      return { started: false, stale: true }
    }
    const request = change
      ? formatChangeRequest(selection, blocks, mode)
      : formatExplanationRequest(selection, mode)
    const current = await conversation(workspaceId)
    const turnId = randomUUID()
    begin(current, request, {
      selection: change ? { ...selection, change: true } : selection,
      mode,
      turnId
    })
    const row = (await localWorkspaces().catch(() => [])).find((item) => item.id === workspaceId)
    const context = await orca.host.call('workspace.readContext', {}).catch(() => null)
    explained = {
      workspaceId,
      name: row?.name ?? null,
      branch: row?.branch ?? null,
      contextKey: contextKey(context)
    }
    orca.panels.post('focusConversation', {
      workspaceId,
      name: explained.name,
      branch: explained.branch
    })
    // The answer streams in the tab: show it. Not awaited: the turn is running, and a slow or
    // failing CLI must not hold up the editor; a failure reaches it as `revealFailed`.
    void revealPanel().catch((error) =>
      orca.panels.post('revealFailed', {
        workspaceId,
        message: error.message,
        turnId,
        ...(requestId ? { requestId } : {})
      })
    )
    return { started: true }
  })

  orca.panels.handle('ask', async (input) => {
    const text = typeof input?.text === 'string' ? input.text.trim().slice(0, 8000) : ''
    if (!text || typeof input?.workspaceId !== 'string') {
      throw hostError('invalid_params', 'A question is required.')
    }
    await requireWorkspaceRoot(input.workspaceId)
    const shown = typeof input.shown === 'string' ? input.shown.slice(0, 200) : undefined
    return begin(await conversation(input.workspaceId), text, { shown })
  })

  orca.panels.handle('cancel', async (input) => {
    const current = conversations.get(input?.workspaceId)
    if (!current?.run) {
      return { cancelled: false }
    }
    current.run.cancelled = true
    current.run.stop()
    return { cancelled: true }
  })

  orca.panels.handle('reset', async (input) => {
    const current = await conversation(input?.workspaceId)
    if (current.run) {
      current.run.cancelled = true
      current.run.stop()
    }
    current.run = null
    current.generation += 1
    current.provider = PROVIDERS.has(input?.provider) ? input.provider : await defaultProvider()
    current.agentSessionId = null
    current.started = false
    current.hashes = {}
    current.instructionFiles = []
    current.turns = []
    current.error = null
    await save(current)
    post(current, true)
    return snapshot(current)
  })

  /** Shows the Code Explainer tab in Orca's right sidebar, through Orca's own CLI. */
  async function revealPanel() {
    try {
      return await revealer.reveal()
    } catch (error) {
      orca.log(`could not show the Code Explainer tab: ${error.message}`)
      throw hostError(
        'unavailable',
        `Could not show the Code Explainer tab (${error.code ?? 'error'}): ${error.message}`
      )
    }
  }
  orca.panels.handle('revealPanel', () => revealPanel())
  orca.commands?.register('code-explainer.revealPanel', async () => {
    const { pluginKey } = await revealPanel()
    return `Showing the Code Explainer tab (${pluginKey}).`
  })

  // The tab follows the focused workspace; conversations are keyed by `workspace.list`'s id.
  orca.panels.handle('focus', async (input) => {
    const context =
      input && 'context' in input ? input.context : await orca.host.call('workspace.readContext', {})
    // Until the focus moves, the tab shows the conversation the last explain went to.
    if (explained && explained.contextKey === contextKey(context)) {
      const { workspaceId, name, branch } = explained
      return { workspaceId, name, branch, local: true }
    }
    explained = null
    if (!context) {
      return { workspaceId: null, name: null, branch: null, local: false }
    }
    const { workspaces } = await orca.host.call('workspace.list', {})
    const candidates = focusCandidates(workspaces, context)
    const row = candidates[0]
    if (!row) {
      return {
        workspaceId: context.workspaceId ?? null,
        name: context.displayName ?? null,
        branch: context.branch ?? null,
        local: false
      }
    }
    return {
      workspaceId: row.id,
      name: row.name ?? context.displayName ?? null,
      branch: row.branch ?? context.branch ?? null,
      local: !row.hostId || row.hostId === 'local'
    }
  })

  orca.panels.handle('stepLines', async (input) => {
    if (typeof input?.workspaceId !== 'string') {
      throw hostError('invalid_params', 'workspaceId is required.')
    }
    const lines =
      Array.isArray(input.lines) &&
      input.lines.length === 2 &&
      input.lines.every((line) => Number.isInteger(line) && line >= 1)
        ? [input.lines[0], input.lines[1]]
        : null
    orca.panels.post('stepLines', {
      workspaceId: input.workspaceId,
      relativePath: typeof input.relativePath === 'string' ? input.relativePath : null,
      lines
    })
    return { sent: true }
  })

  orca.panels.handle('state', async (input) => {
    if (typeof input?.workspaceId !== 'string') {
      throw hostError('invalid_params', 'workspaceId is required.')
    }
    return snapshot(await conversation(input.workspaceId))
  })
}

export function deactivate() {
  for (const run of live.runs) {
    run.stop()
  }
  live.runs.clear()
  live.mcp?.close()
}
