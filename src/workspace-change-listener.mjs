// Which workspace a `workspace.readContext` answer or `workspace.changed` context names, as one
// string. Its terminals are left out: Orca also sends `workspace.changed` when a terminal in the
// focused workspace opens, closes or is renamed, and that is not a change of workspace.
// Shared by the worker (plain .mjs) and the Code Explainer tab.

/** @param {{ workspaceId?: string, displayName?: string, branch?: string } | null | undefined} context */
export function contextKey(context) {
  if (!context) {
    return null
  }
  return JSON.stringify([context.workspaceId ?? '', context.displayName ?? '', context.branch ?? ''])
}
