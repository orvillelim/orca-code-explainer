import './editor.css'
import { monaco } from '../shared/monaco-setup'
import { blockLines } from '../shared/change-highlight/line-diff.mjs'
import { captureSelection, installExplainMenu } from './selection-action'
import {
  capBlocks,
  debounced,
  fitExplainInput,
  lastSelectedLine,
  rateLimit,
  unlocatedBase
} from './change-highlight/change-view'
import { installChangeMarks } from './change-highlight/change-marks'
import { fingerprintText } from '../text-fingerprint.mjs'
import { followOrcaTypography } from './editor-typography'
import { installEditorZoom, setHintScale } from './editor-zoom'
import { createEditorNotice } from './editor-notice'
import { BASE_FONT_SIZE, CURSOR_IN_CHANGE, REVEAL_FAILED_NOTICE } from '../shared/constants.mjs'
import { registerGodotLanguages } from '../shared/godot-languages'
import { rememberLanguage, rememberedLanguage } from './language-memory'
import type { ExplainMode, ExplainSelection, LocatedFile, StepLines } from '../models/protocol'

function byId(id: string): HTMLElement {
  const node = document.getElementById(id)
  if (!node) {
    throw new Error(`editor.html lacks #${id}`)
  }
  return node
}

registerGodotLanguages()

/** Returning to the tab fires several events at once: the marks re-read once, after this pause. */
const REFRESH_DELAY_MS = 250
/** An unknown file (new, unsaved) is searched for at most this often. */
const LOCATE_INTERVAL_MS = 10_000

const orca = globalThis.orca
const editorRoot = byId('editor')
const notice = createEditorNotice(byId('notice'), () =>
  orca.plugin.request('revealPanel', undefined)
)

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function themeName(): string {
  return document.documentElement.classList.contains('dark') ? 'vs-dark' : 'vs'
}

/** Monaco's language for a path, by file name or extension, as Orca's editor picks it. */
function languageFor(relativePath: string): string {
  const name = relativePath.split('/').pop()?.toLowerCase() ?? ''
  for (const language of monaco.languages.getLanguages()) {
    if (language.filenames?.some((candidate) => candidate.toLowerCase() === name)) {
      return language.id
    }
  }
  let best = { id: 'plaintext', length: 0 }
  for (const language of monaco.languages.getLanguages()) {
    for (const extension of language.extensions ?? []) {
      if (name.endsWith(extension.toLowerCase()) && extension.length > best.length) {
        best = { id: language.id, length: extension.length }
      }
    }
  }
  return best.id
}

/** Orca names no path, so the worker finds the file whose text this is. */
function locate(text: string): Promise<LocatedFile> {
  const { hash, length } = fingerprintText(text)
  return orca.plugin.request('locate', {
    fingerprint: { hash, length, lines: text.split('\n').length }
  })
}

async function start(): Promise<void> {
  if (!orca.document) {
    throw new Error('Code Explainer runs as an editor.')
  }
  const session = await orca.document.session<string>()
  // The text as opened is the saved file, so it matches before any edit. Why asked now: the
  // worker may have to start and search, which runs while Monaco builds the editor.
  const openedHash = fingerprintText(session.value).hash
  const locating = locate(session.value)
  locating.catch(() => undefined)
  const model = monaco.editor.createModel(
    session.value,
    (await rememberedLanguage(openedHash)) ?? 'plaintext'
  )
  const instance = monaco.editor.create(editorRoot, {
    model,
    theme: themeName(),
    readOnly: session.readOnly,
    automaticLayout: true,
    scrollBeyondLastLine: false,
    lineNumbers: 'on',
    renderLineHighlight: 'line',
    tabSize: 2,
    smoothScrolling: true,
    cursorSmoothCaretAnimation: 'off',
    padding: { top: 0 },
    fontSize: BASE_FONT_SIZE,
    dropIntoEditor: { enabled: false }
  })
  instance.focus()

  // Why a flag: Orca's own document must not echo back to it as an edit.
  let applyingOutside = false
  model.onDidChangeContent(() => {
    if (!applyingOutside) {
      session.change(model.getValue())
    }
  })
  session.onReplace((value) => {
    applyingOutside = true
    try {
      // Kept on the undo stack, so undo still works after an outside write.
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: value }], () => null)
    } finally {
      applyingOutside = false
    }
  })
  orca.document.onDidChange((document) => instance.updateOptions({ readOnly: document.readOnly }))
  const editorZoomedByOrca = followOrcaTypography(
    instance,
    () => monaco.editor.remeasureFonts(),
    setHintScale
  )

  // --- Answers live in the Code Explainer tab; this editor highlights a walkthrough's lines ---
  let file: LocatedFile | null = null
  // A walkthrough step's source lines, highlighted while the answer's file is the open one.
  const stepLines = instance.createDecorationsCollection()
  const highlightStepLines = ({ workspaceId, relativePath, lines }: StepLines): void => {
    if (
      !lines ||
      !relativePath ||
      relativePath !== file?.relativePath ||
      workspaceId !== file.workspaceId
    ) {
      stepLines.clear()
      return
    }
    const to = Math.min(lines[1], model.getLineCount())
    const from = Math.min(lines[0], to)
    stepLines.set([
      {
        range: new monaco.Range(from, 1, to, 1),
        options: {
          isWholeLine: true,
          className: 'wt-line',
          linesDecorationsClassName: 'wt-line-gutter'
        }
      }
    ])
    instance.revealLinesInCenterIfOutsideViewport(from, to)
  }
  orca.plugin.on('stepLines', highlightStepLines)
  // The explain this editor sent last: only its failure to show the tab is this editor's to show.
  let pendingRequest: string | null = null
  orca.plugin.on('revealFailed', ({ requestId }) => {
    if (requestId && requestId === pendingRequest) {
      notice.show(REVEAL_FAILED_NOTICE, { showTab: true })
    }
  })
  orca.on('theme', () => monaco.editor.setTheme(themeName()))
  installEditorZoom({ instance, editorZoomedByOrca })

  /** `opened`: the file was found by the text it opened with, so its language is remembered. */
  const applyLocated = (located: LocatedFile, opened = false): void => {
    file = located
    if (located.relativePath) {
      const languageId = languageFor(located.relativePath)
      monaco.editor.setModelLanguage(model, languageId)
      if (opened) {
        void rememberLanguage(openedHash, languageId).catch(() => undefined)
      }
    }
  }
  // --- Lines changed since the last commit ---
  /** The worker answered where the file is (found or not): before that, no note yet. */
  let locateAnswered = false
  const marks = installChangeMarks(instance, {
    root: byId('changes'),
    fetchBase: async () => {
      if (!file?.workspaceId || !file.relativePath) {
        return unlocatedBase(locateAnswered)
      }
      return orca.plugin.request('fileBase', {
        workspaceId: file.workspaceId,
        relativePath: file.relativePath
      })
    }
  })
  const cursorInChange = instance.createContextKey<boolean>(CURSOR_IN_CHANGE, false)
  marks.onCursorInBlock((inBlock) => cursorInChange.set(inBlock))
  /** An unknown file is searched for again now and then, not on every push: searching reads files. */
  const mayLocate = rateLimit(LOCATE_INTERVAL_MS)
  /** Finds the file again when it is still unknown (it may have been saved since), then re-reads. */
  const refreshNow = (): void => {
    if (file?.relativePath) {
      marks.refresh()
      return
    }
    if (!mayLocate()) {
      return
    }
    void locate(model.getValue())
      .then((located) => {
        if (located.relativePath) {
          applyLocated(located)
          marks.refresh()
        }
      })
      .catch(() => undefined)
  }
  // Coming back fires both `focus` and `visibilitychange`: one read for both.
  const refreshMarks = debounced(refreshNow, REFRESH_DELAY_MS)
  // A commit leaves the text alone, so the marks re-read HEAD when the tab or window comes back,
  // when another editor saw HEAD move, and when Orca pushes new text (an agent's edit).
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refreshMarks()
    }
  })
  window.addEventListener('focus', refreshMarks)
  orca.plugin.on('headMoved', ({ workspaceId, head }) => {
    // This editor's own read may be what told the worker HEAD moved: then it is current already.
    if (workspaceId === file?.workspaceId && marks.base()?.head !== head) {
      refreshMarks()
    }
  })
  session.onReplace(() => {
    if (!file?.relativePath) {
      refreshMarks()
    }
  })

  void locating
    .then((located) => applyLocated(located, true))
    .catch((error: unknown) => console.warn('Code Explainer: could not find this file', error))
    .finally(() => {
      locateAnswered = true
      marks.refresh()
    })

  const explain = async (mode: ExplainMode): Promise<void> => {
    if (!file?.relativePath) {
      applyLocated(
        await locate(model.getValue()).catch(
          () => file ?? { workspaceId: null, relativePath: null, alsoMatches: [] }
        )
      )
    }
    stepLines.clear()
    notice.hide()
    if (!file?.workspaceId) {
      notice.show('Open this file from a project on this computer to explain it.')
      return
    }
    // Only the cursor in a changed block (a shortcut, no selection): explain the whole block.
    const current = instance.getSelection()
    if (!current || current.isEmpty()) {
      const block = marks.atCursor()
      if (!block) {
        return
      }
      const [from, to] = blockLines(block)
      instance.setSelection(new monaco.Selection(from, 1, to, model.getLineMaxColumn(to)))
      instance.revealLinesInCenterIfOutsideViewport(from, to)
      // The block is selected to show what is explained; the action already ran, so no menu.
      menu.hide()
    }
    const contextLines = await orca.settings.get('contextLines').catch(() => undefined)
    const selection = captureSelection(
      instance,
      {
        workspaceId: file.workspaceId,
        relativePath: file.relativePath,
        languageId: model.getLanguageId()
      },
      typeof contextLines === 'number' ? contextLines : 20
    )
    if (!selection) {
      return
    }
    const change = menu.asChange() ? changeOf(selection) : undefined
    if (change) {
      selection.change = change
    }
    const requestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    pendingRequest = requestId
    try {
      // Cut to the frame's request limit: a large new file is one block as long as the file.
      const answer = await orca.plugin.request(
        'explain',
        fitExplainInput({ selection, mode, requestId })
      )
      if (!answer.started) {
        marks.refresh()
        notice.show(
          'The last commit changed since the marks were drawn. They are up to date now: explain again.'
        )
      }
    } catch (error) {
      notice.show(errorMessage(error), { showTab: true })
    }
  }
  /** The changed blocks the selection touches, with their lines as they are now. */
  const changeOf = (selection: ExplainSelection): ExplainSelection['change'] => {
    const last = lastSelectedLine({
      startLineNumber: selection.startLine,
      endLineNumber: selection.endLine,
      endColumn: selection.endColumn
    })
    const touched = marks.touching(selection.startLine, last)
    const base = marks.base()
    if (touched.length === 0 || !base) {
      return undefined
    }
    // A selection over many changes sends the first ones and says how many more there are.
    const { blocks, omitted } = capBlocks(touched)
    return {
      baseHash: base.hash,
      ...(omitted > 0 ? { omitted } : {}),
      blocks: blocks.map(({ oldStart, oldLines, newStart, newLines }) => ({
        oldStart,
        oldLines,
        newStart,
        newLines,
        newText:
          newLines === 0
            ? ''
            : model.getValueInRange({
                startLineNumber: newStart,
                startColumn: 1,
                endLineNumber: newStart + newLines - 1,
                endColumn: model.getLineMaxColumn(newStart + newLines - 1)
              })
      }))
    }
  }
  const menu = installExplainMenu(
    instance,
    (mode) => void explain(mode),
    (selected) =>
      marks.touching(selected.startLineNumber, lastSelectedLine(selected)).length > 0
  )
  marks.onBlocksChanged(() => menu.refresh())
}

start().catch((error: unknown) => {
  editorRoot.textContent = `Code Explainer could not open this file: ${errorMessage(error)}`
})
