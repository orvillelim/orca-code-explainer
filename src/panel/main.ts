// The Code Explainer tab in Orca's right sidebar: the focused workspace's conversation. The worker
// holds every conversation; this page asks for the focused one's `state` and redraws on each
// `conversation` post, so a page Orca reloads loses nothing.
import './panel.css'
import { registerGodotLanguages } from '../shared/godot-languages'
import { createExplainPane } from './explain-pane'
import { installPaneZoom } from './panel-zoom'
import { placeholderFor, workspaceTitle } from './panel-view'
import type {
  ConversationSnapshot,
  FocusedWorkspace,
  Provider,
  WorkspaceContext
} from '../protocol'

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
/** Bumped on each focus change, so a slow answer for an earlier workspace is dropped. */
let generation = 0
/** Why the tab did not open by itself, per workspace, until that workspace's next answer. */
const revealFailures = new Map<string, string>()

const pane = createExplainPane(root, {
  ask: (text, shown) => {
    const workspaceId = focused?.workspaceId
    if (workspaceId) {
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
      clearStepLines()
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

function clearStepLines(): void {
  const workspaceId = focused?.workspaceId
  if (workspaceId) {
    void orca.plugin
      .request('stepLines', { workspaceId, relativePath: null, lines: null })
      .catch(() => undefined)
  }
}

function show(snapshot: ConversationSnapshot): void {
  if (snapshot.workspaceId !== focused?.workspaceId) {
    return
  }
  // A new turn means the person found the tab; the note has done its job.
  if (snapshot.busy) {
    revealFailures.delete(snapshot.workspaceId)
  }
  pane.setNotice(revealNotice(snapshot.workspaceId))
  pane.render(snapshot)
}

function revealNotice(workspaceId: string): string | null {
  const failure = revealFailures.get(workspaceId)
  return failure ? `This tab could not open by itself: ${failure}` : null
}

async function focus(context: WorkspaceContext | null): Promise<void> {
  const mine = ++generation
  const stale = (): boolean => mine !== generation
  pane.setNotice(null)
  if (!context) {
    focused = null
    pane.setTitle('Code Explainer')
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
    if (stale()) {
      return
    }
    focused = next
    pane.setTitle(workspaceTitle(next, context))
    if (!next.workspaceId) {
      pane.showPlaceholder(placeholderFor({ kind: 'not-a-project' }))
      return
    }
    const snapshot = await orca.plugin.request('state', { workspaceId: next.workspaceId })
    if (stale()) {
      return
    }
    if (!next.local && snapshot.turns.length === 0) {
      pane.showPlaceholder(placeholderFor({ kind: 'not-a-project' }))
      return
    }
    pane.scrollToEnd()
    show(snapshot)
  } catch (error) {
    if (!stale()) {
      pane.showPlaceholder(placeholderFor({ kind: 'error', message: errorMessage(error) }))
    }
  }
}

orca.plugin.on('conversation', (snapshot: ConversationSnapshot) => show(snapshot))
orca.plugin.on('revealFailed', ({ workspaceId, message }) => {
  revealFailures.set(workspaceId, message)
  if (workspaceId === focused?.workspaceId) {
    pane.setNotice(revealNotice(workspaceId))
  }
})

pane.showPlaceholder(placeholderFor({ kind: 'loading' }))
// Each new subscriber first gets the current context, and every later focus change.
let heard = false
orca.on('workspace.changed', ({ context }) => {
  heard = true
  void focus(context)
})
// Why also read it: an older host might not replay the current context to a new subscriber.
void orca.host
  .call('workspace.readContext', {})
  .then((context) => {
    if (!heard) {
      void focus(context)
    }
  })
  .catch((error: unknown) => {
    if (!heard) {
      pane.showPlaceholder(placeholderFor({ kind: 'error', message: errorMessage(error) }))
    }
  })
