/**
 * Messages between the editor frame, the Code Explainer tab and the worker. The worker (plain .mjs)
 * follows these shapes.
 */
import { BREAKDOWN_DIAGRAM_PROMPT, CALL_TREE_PROMPT, type ExplainMode } from './explain-modes.mjs'

export type { ExplainMode }

export type Provider = 'claude' | 'codex'

/** Where the open file is, found by content: Orca gives a plugin editor no path. */
export type LocatedFile = {
  workspaceId: string | null
  /** Null for a new file, or one whose saved text no longer matches the editor. */
  relativePath: string | null
  /** Other files with the same text; the first match is used. */
  alsoMatches: string[]
}

export type TextFingerprint = { hash: string; length: number; lines: number }

/** What the frame captured from its Monaco buffer, unsaved edits included. */
export type ExplainSelection = {
  workspaceId: string
  relativePath: string | null
  languageId: string
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
  text: string
  /** The selection with up to `contextLines` lines on each side. */
  surrounding: string
  surroundingStartLine: number
  /** The selection was cut to fit the request size. */
  trimmed: boolean
  /** "As a change": the changed blocks the selection touches; the worker reads their old lines. */
  change?: ExplainChange
}

/** A block changed since the last commit, as the editor's line diff found it (1-based lines). */
export type ChangeBlockRequest = {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  /** The block's lines in the editor's buffer now. */
  newText: string
  /** `newText` was cut to fit the request size. */
  trimmed?: boolean
}

/** The worker reads the old lines from HEAD itself, following a staged rename. */
export type ExplainChange = {
  /** The first blocks the selection touches (at most 50). */
  blocks: ChangeBlockRequest[]
  /** How many more blocks the selection touches, left out. */
  omitted?: number
  /**
   * `fingerprintText(committed text).hash` of the text the blocks were diffed against. The worker
   * reads the committed text again and refuses (`stale`) when it differs: a commit since then.
   */
  baseHash: string
}

/**
 * How the file relates to the last commit. `tracked` and `renamed` have committed text; `added`,
 * `untracked` and `no-commits` have none (every line is new); `ignored`, `not-git` and
 * `unavailable` draw no marks and say why in `reason`.
 */
export type BaseStatus =
  | 'tracked'
  | 'renamed'
  | 'added'
  | 'untracked'
  | 'no-commits'
  | 'ignored'
  | 'not-git'
  | 'unavailable'

/** The file's text at the last commit (HEAD). */
export type FileBase = {
  status: BaseStatus
  text: string
  /** The commit compared with; null without one. */
  head: string | null
  /** `renamed`: the old path, relative to the workspace. */
  basePath?: string
  /** A file of a submodule or nested repository: that repository's folder, relative to the workspace. */
  repository?: string
  reason?: string
}

export type TurnStatus = 'streaming' | 'done' | 'error' | 'cancelled'

export type Turn = {
  id: string
  role: 'user' | 'assistant'
  text: string
  status: TurnStatus
  /** User turns that came from a selection; `change` when it was explained as a change. */
  selection?: { relativePath: string; startLine: number; endLine: number; change?: boolean }
  /** User turns from the selection menu: which of its actions. */
  mode?: ExplainMode
  /** Assistant turns: project reads the agent made, as one-line summaries. */
  tools: string[]
}

/** What `workspace.readContext` and the `workspace.changed` event name as the focused workspace. */
export type WorkspaceContext = {
  workspaceId?: string
  branch: string
  displayName: string
}

/** The focused workspace as the worker keys conversations: by `workspace.list`'s id. */
export type FocusedWorkspace = {
  workspaceId: string | null
  name: string | null
  branch: string | null
  /** Orca lists it as a project workspace on this computer, so code from it can be explained. */
  local: boolean
}

/** A walkthrough step's lines; null `lines` clears the highlight. */
export type StepLines = {
  workspaceId: string
  relativePath: string | null
  lines: [number, number] | null
}

export type ConversationSnapshot = {
  workspaceId: string
  provider: Provider
  busy: boolean
  error: string | null
  instructionFiles: string[]
  turns: Turn[]
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    locate: { input: { fingerprint: TextFingerprint }; output: LocatedFile }
    /** The file's committed text, for the change marks. Refuses secrets, binary and large files. */
    fileBase: { input: { workspaceId: string; relativePath: string }; output: FileBase }
    explain: {
      /** `requestId` comes back in `revealFailed`, so only the editor that asked shows it. */
      input: { selection: ExplainSelection; mode?: ExplainMode; requestId?: string }
      /**
       * Answers once the turn starts; the worker then shows the tab without holding this up.
       * `stale`: the change's committed text moved since the marks were drawn; nothing started.
       */
      output: { started: true } | { started: false; stale: true }
    }
    ask: {
      /** `shown` replaces a long prompt in the transcript. */
      input: { workspaceId: string; text: string; shown?: string }
      output: { started: true }
    }
    cancel: { input: { workspaceId: string }; output: { cancelled: boolean } }
    reset: { input: { workspaceId: string; provider?: Provider }; output: ConversationSnapshot }
    state: { input: { workspaceId: string }; output: ConversationSnapshot }
    /** Which conversation the tab shows for this context; without one, the worker reads it. */
    focus: { input: { context?: WorkspaceContext | null }; output: FocusedWorkspace }
    /** Shows the Code Explainer tab in Orca's right sidebar (through Orca's CLI). */
    revealPanel: { input: undefined; output: { revealed: true; pluginKey: string } }
    /** The tab's walkthrough moved to a step: the worker passes it on to the editors. */
    stepLines: { input: StepLines; output: { sent: true } }
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginPanelEvents {
    /** The whole conversation of one workspace, throttled while it streams. */
    conversation: ConversationSnapshot
    /** Highlight a walkthrough step's lines in the editor showing that file. */
    stepLines: StepLines
    /** An explain went to this workspace's conversation: the tab shows it until the focus moves. */
    focusConversation: { workspaceId: string; name: string | null; branch: string | null }
    /** HEAD moved in this workspace (a commit): editors read their file's committed text again. */
    headMoved: { workspaceId: string; head: string | null }
    /** An explain could not switch the sidebar to the tab. `turnId`: the turn it started. */
    revealFailed: { workspaceId: string; message: string; turnId?: string; requestId?: string }
  }
}

/** A chip's label, and the follow-up it sends when that is longer than the label. */
export type Suggestion = { label: string; prompt?: string }

export const SUGGESTIONS: readonly Suggestion[] = [
  { label: 'Show the call tree', prompt: CALL_TREE_PROMPT },
  { label: 'Show the breakdown diagram', prompt: BREAKDOWN_DIAGRAM_PROMPT },
  { label: 'Why was it designed this way?' },
  { label: 'What does it depend on, and what depends on it?' },
  { label: 'Which edge cases can break it?' }
]
