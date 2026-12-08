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

/** The header's title: the workspace's name, with its branch when that tells checkouts apart. */
export function workspaceTitle(
  focused: { name: string | null },
  context: { displayName: string; branch: string } | null
): string {
  const name = focused.name ?? context?.displayName ?? ''
  const branch = context?.branch ?? ''
  if (!name) {
    return 'Code Explainer'
  }
  return branch && branch !== name ? `${name} · ${branch}` : name
}
