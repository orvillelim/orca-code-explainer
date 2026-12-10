// The Code Explainer tab in Orca's right sidebar. It shows the focused workspace's conversation,
// or the one an explain just went to (the explained file can live in another workspace). The
// worker holds every conversation; this page asks for one's `state` and redraws on each
// `conversation` post, so a page Orca reloads loses nothing.
import './panel.css'
import { contextKey } from '../workspace-change-listener.mjs'
import { registerGodotLanguages } from '../shared/godot-languages'
import { createExplainPane } from './explain-pane'
import { installPaneZoom } from './panel-zoom'
import {
  createFocusTracker,
  placeholderFor,
  revealFailureIsStale,
  workspaceTitle,
  type RevealFailure
} from './panel-view'
import type {
  ConversationSnapshot,
  FocusedWorkspace,
  Provider,
  WorkspaceContext
} from '../models/protocol'

registerGodotLanguages()

const orca = globalThis.orca
const root = document.getElementById('pane')
if (!root) {
  throw new Error('panel.html lacks #pane')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The workspace shown now; null until the first focus answers. */
let focused: FocusedWorkspace | null = null
/** The last focus context handled: the title shows its branch. */
let lastContext: WorkspaceContext | null = null
/** Bumped on each switch, so a slow answer for an earlier workspace is dropped. */
let generation = 0
/** Why the tab did not open by itself, per workspace, until a newer question is asked. */
const revealFailures = new Map<string, RevealFailure>()
const focusTracker = createFocusTracker(contextKey)
/** A snapshot that arrived while the tab was hidden, drawn when it is shown again. */
let deferred: ConversationSnapshot | null = null

const pane = createExplainPane(root, {
  ask: (text, shown) => {
    const workspaceId = focused?.workspaceId
    if (workspaceId) {
      forgetRevealFailure(workspaceId)
      void orca.plugin
        .request('ask', { workspaceId, text, ...(shown ? { shown } : {}) })
        .catch((error: unknown) => pane.showError(errorMessage(error)))
    }
  },
  cancel: () => {
    const workspaceId = focused?.workspaceId
    if (workspaceId) {
      void orca.plugin.request('cancel', { workspaceId }).catch(() => undefined)
    }
  },
  reset: (provider: Provider) => {
    const workspaceId = focused?.workspaceId
    if (workspaceId) {
      forgetRevealFailure(workspaceId)
      clearStepLines(workspaceId)
      void orca.plugin
        .request('reset', { workspaceId, provider })
        .then(show)
        .catch((error: unknown) => pane.showError(errorMessage(error)))
    }
  },
  onStepLines: (relativePath, lines) => {
    const workspaceId = focused?.workspaceId
    if (workspaceId) {
      void orca.plugin
        .request('stepLines', { workspaceId, relativePath, lines })
        .catch(() => undefined)
    }
  }
})
const zoom = installPaneZoom()
zoom.onChange(pane.enableZoom(zoom.zoom))

/** Takes a walkthrough step's highlight out of that workspace's editors. */
function clearStepLines(workspaceId: string | null | undefined): void {
  if (workspaceId) {
    void orca.plugin
      .request('stepLines', { workspaceId, relativePath: null, lines: null })
      .catch(() => undefined)
  }
}

function forgetRevealFailure(workspaceId: string): void {
  if (revealFailures.delete(workspaceId) && workspaceId === focused?.workspaceId) {
    pane.setNotice(null)
  }
}

function revealNotice(workspaceId: string): string | null {
  const failure = revealFailures.get(workspaceId)
  return failure ? `This tab could not open by itself: ${failure.message}` : null
}

function show(snapshot: ConversationSnapshot): void {
  if (snapshot.workspaceId !== focused?.workspaceId) {
    return
  }
  const failure = revealFailures.get(snapshot.workspaceId)
  if (failure && revealFailureIsStale(failure, snapshot.turns)) {
    revealFailures.delete(snapshot.workspaceId)
  }
  // Why wait while hidden: a kept page would re-parse every streamed update nobody sees. Where
  // Orca gives no visibility signal the page always reads as visible and draws as it goes.
  if (document.visibilityState === 'hidden') {
    deferred = snapshot
    return
  }
  deferred = null
  pane.setNotice(revealNotice(snapshot.workspaceId))
  pane.render(snapshot)
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && deferred) {
    show(deferred)
  }
})
// Orca closed the page: no step stays highlighted for a walkthrough nobody can see.
window.addEventListener('pagehide', () => clearStepLines(focused?.workspaceId))

/**
 * Shows `next`'s conversation. Moving to another workspace drops the old one's step highlight
 * and starts at the newest answer; the same workspace keeps the reader's place.
 */
async function showWorkspace(next: FocusedWorkspace, stale: () => boolean): Promise<void> {
  const moved = next.workspaceId !== focused?.workspaceId
  if (moved) {
    clearStepLines(focused?.workspaceId)
    deferred = null
  }
  focused = next
  pane.setTitle(workspaceTitle(next, lastContext))
  if (!next.workspaceId) {
    pane.setNotice(null)
    pane.showPlaceholder(placeholderFor({ kind: 'not-a-project' }))
    return
  }
  const snapshot = await orca.plugin.request('state', { workspaceId: next.workspaceId })
  if (stale()) {
    return
  }
  if (!next.local && snapshot.turns.length === 0) {
    pane.setNotice(null)
    pane.showPlaceholder(placeholderFor({ kind: 'not-a-project' }))
    return
  }
  if (moved) {
    pane.scrollToEnd()
  }
  show(snapshot)
}

async function focus(context: WorkspaceContext | null): Promise<void> {
  const mine = ++generation
  const stale = (): boolean => mine !== generation
  lastContext = context
  if (!context) {
    clearStepLines(focused?.workspaceId)
    focused = null
    deferred = null
    pane.setTitle('Code Explainer')
    pane.setNotice(null)
    pane.showPlaceholder(placeholderFor({ kind: 'no-workspace' }))
    return
  }
  // Why only when nothing is drawn yet: switching workspaces keeps the old one on screen for the
  // moment the new one takes, rather than flashing a loading line.
  if (!focused) {
    pane.showPlaceholder(placeholderFor({ kind: 'loading' }))
  }
  try {
    const next = await orca.plugin.request('focus', { context })
    if (!stale()) {
      await showWorkspace(next, stale)
    }
  } catch (error) {
    if (!stale()) {
      pane.showPlaceholder(placeholderFor({ kind: 'error', message: errorMessage(error) }))
    }
  }
}

/** Only a change of workspace reloads the tab; a terminal opening or renamed in it does not. */
function onContext(context: WorkspaceContext | null): void {
  if (focusTracker.changed(context)) {
    void focus(context)
  }
}

orca.plugin.on('conversation', (snapshot: ConversationSnapshot) => show(snapshot))
// An explain went to this conversation: show it, even when the focused workspace is another.
orca.plugin.on('focusConversation', ({ workspaceId, name, branch }) => {
  const mine = ++generation
  // A new question was asked: follow its answer, wherever the reader had scrolled.
  pane.scrollToEnd()
  void showWorkspace({ workspaceId, name, branch, local: true }, () => mine !== generation).catch(
    (error: unknown) => pane.showError(errorMessage(error))
  )
})
orca.plugin.on('revealFailed', ({ workspaceId, message, turnId }) => {
  revealFailures.set(workspaceId, { message, ...(turnId ? { turnId } : {}) })
  if (workspaceId === focused?.workspaceId) {
    pane.setNotice(revealNotice(workspaceId))
  }
})

pane.showPlaceholder(placeholderFor({ kind: 'loading' }))
// Each new subscriber first gets the current context, and every later focus change.
let heard = false
orca.on('workspace.changed', ({ context }) => {
  heard = true
  onContext(context)
})
// Why also read it: an older host might not replay the current context to a new subscriber.
void orca.host
  .call('workspace.readContext', {})
  .then((context) => {
    if (!heard) {
      onContext(context)
    }
  })
  .catch((error: unknown) => {
    if (!heard) {
      pane.showPlaceholder(placeholderFor({ kind: 'error', message: errorMessage(error) }))
    }
  })
