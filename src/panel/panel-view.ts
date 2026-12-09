// What the Code Explainer tab says when it has no conversation to draw. No DOM: tested in Node.

export type Placeholder =
  | { kind: 'loading' }
  | { kind: 'no-workspace' }
  | { kind: 'not-a-project' }
  | { kind: 'error'; message: string }

export function placeholderFor(state: Placeholder): string {
  switch (state.kind) {
    case 'loading':
      return 'Loading the conversation…'
    case 'no-workspace':
      return 'Open a workspace to see its Code Explainer conversation.'
    case 'not-a-project':
      return 'Code Explainer explains code in project workspaces on this computer. Open a file from one in a Code Explainer editor, highlight code and pick Explain.'
    case 'error':
      return `Could not load the conversation: ${state.message}`
  }
}

/**
 * Under the empty conversation: why highlighting code in a common file can show no menu. Orca keeps
 * these types for its own Source editor and opens them there first, in every new tab.
 */
export const SOURCE_FIRST_HINT =
  'Orca opens .ts, .js, .json, .md and similar files in Source first. Pick Code Explainer beside Source at the top of the file\'s tab.'

/** The header's title: the workspace's name, with its branch when that tells checkouts apart. */
export function workspaceTitle(
  focused: { name: string | null; branch?: string | null },
  context: { displayName: string; branch: string } | null
): string {
  const name = focused.name ?? context?.displayName ?? ''
  const branch = focused.branch ?? context?.branch ?? ''
  if (!name) {
    return 'Code Explainer'
  }
  return branch && branch !== name ? `${name} · ${branch}` : name
}

/**
 * Tells a real change of workspace from the rest of `workspace.changed`: Orca also sends it when a
 * terminal in the focused workspace opens, closes or is renamed, which must not reload the tab.
 */
export function createFocusTracker<C>(key: (context: C) => string | null) {
  let last: string | null | undefined
  return {
    /** True when `context` names another workspace than the last one handled (or is the first). */
    changed(context: C): boolean {
      const next = key(context)
      if (next === last) {
        return false
      }
      last = next
      return true
    }
  }
}

/** Why the tab did not open by itself, for the turn that explain started. */
export type RevealFailure = { message: string; turnId?: string }

/**
 * The note has done its job once a newer question is asked: the last user turn is no longer the
 * one whose explain failed to show the tab. The failing turn itself keeps it while it streams.
 */
export function revealFailureIsStale(
  failure: RevealFailure,
  turns: readonly { id: string; role: string }[]
): boolean {
  if (!failure.turnId) {
    return false
  }
  const lastQuestion = [...turns].reverse().find((turn) => turn.role === 'user')
  return lastQuestion !== undefined && lastQuestion.id !== failure.turnId
}

/** Where a question's code is: `path:12–20`, with ` (change)` when it was explained as a change. */
export function selectionLabel(selection: {
  relativePath: string
  startLine: number
  endLine: number
  change?: boolean
}): string {
  const { relativePath, startLine, endLine } = selection
  const lines = endLine === startLine ? `${startLine}` : `${startLine}–${endLine}`
  return `${relativePath}:${lines}${selection.change ? ' (change)' : ''}`
}
