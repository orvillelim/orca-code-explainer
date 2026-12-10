// Marks the lines changed since the last commit: a green bar for added lines, a blue one for
// modified lines, a red wedge where lines were removed, a hover with the old lines, and a
// "Change n of m" control. The worker reads the committed text; the diff runs here, on the buffer.
import type { editor } from 'monaco-editor'
import { monaco } from '../../shared/monaco-setup'
import {
  blockAt,
  blockLines,
  blocksTouching,
  diffLines,
  modelLines,
  type ChangeBlock
} from '../../shared/change-highlight/line-diff.mjs'
import type { FileBase } from '../../models/protocol'
import { fingerprintText } from '../../text-fingerprint.mjs'
import { baseNote, changeLabel, stepBlock } from './change-view'

/** How long typing must pause before the marks follow. */
const DIFF_DELAY_MS = 300
/** A slow base read shows "Checking changes…" only after this long. */
const LOADING_DELAY_MS = 400
/** Past this many lines the buffer is not compared: the diff would hold up typing. */
const MAX_DIFF_LINES = 50_000
/** At most this many old lines in a hover. */
const HOVER_MAX_LINES = 40

type Options = {
  /** The file's committed text; null while the file is unknown (unsaved, not found). */
  fetchBase: () => Promise<FileBase | null>
  /** The control and note at the top of the editor. */
  root: HTMLElement
}

export type ChangeMarks = {
  /** Reads the committed text again (a commit, the tab shown again, the file found). */
  refresh: () => void
  /** The blocks a selection of lines touches, as the buffer is now (a pending diff runs first). */
  touching: (startLine: number, endLine: number) => ChangeBlock[]
  /** The block at the cursor's line, if any, as the buffer is now. */
  atCursor: () => ChangeBlock | null
  /** The committed text's fingerprint and HEAD the blocks were diffed against; null without one. */
  base: () => { hash: string; head: string | null } | null
  /** Called when the cursor enters or leaves a block. */
  onCursorInBlock: (listener: (inBlock: boolean) => void) => void
  /** Called after the blocks were computed again. */
  onBlocksChanged: (listener: () => void) => void
}

export function installChangeMarks(
  instance: editor.IStandaloneCodeEditor,
  { fetchBase, root }: Options
): ChangeMarks {
  const model = instance.getModel()
  if (!model) {
    throw new Error('The editor has no model.')
  }
  const decorations = instance.createDecorationsCollection()
  /** The committed text as model lines, kept as read: each diff compares the buffer with these. */
  let baseLines: string[] | null = null
  let baseInfo: { hash: string; head: string | null } | null = null
  let blocks: ChangeBlock[] = []
  /** Scrolled to the first change once, when the file opened with changes. */
  let revealedFirst = false
  let generation = 0

  // --- The control: "Change n of m ↑ ↓", or a one-line note when there are no marks ---
  const label = document.createElement('span')
  label.className = 'changes-label'
  const previous = document.createElement('button')
  previous.type = 'button'
  previous.className = 'pane-button pane-icon changes-step'
  previous.textContent = '↑'
  previous.title = 'Previous change (⇧⌥F5)'
  const next = document.createElement('button')
  next.type = 'button'
  next.className = 'pane-button pane-icon changes-step'
  next.textContent = '↓'
  next.title = 'Next change (⌥F5)'
  const dismiss = document.createElement('button')
  dismiss.type = 'button'
  dismiss.className = 'pane-button pane-icon'
  dismiss.textContent = '×'
  dismiss.title = 'Dismiss'
  root.append(label, previous, next, dismiss)
  root.hidden = true
  let noteDismissed = false
  for (const button of [previous, next, dismiss]) {
    // Keeps the editor's selection and focus.
    button.addEventListener('mousedown', (event) => event.preventDefault())
  }
  dismiss.addEventListener('click', () => {
    noteDismissed = true
    root.hidden = true
  })

  const showNote = (text: string | null): void => {
    root.classList.add('changes-note')
    label.textContent = text ?? ''
    label.title = text ?? ''
    previous.hidden = true
    next.hidden = true
    dismiss.hidden = false
    root.hidden = text === null || noteDismissed
  }
  const showCount = (): void => {
    root.classList.remove('changes-note')
    const line = instance.getPosition()?.lineNumber ?? 1
    label.textContent = changeLabel(blockAt(blocks, line), blocks.length)
    label.title = 'Lines changed since the last commit'
    previous.hidden = false
    next.hidden = false
    dismiss.hidden = true
    root.hidden = blocks.length === 0
  }

  // --- Hover: the old lines of the block under the pointer, over the gutter ---
  const hover = document.createElement('div')
  hover.className = 'changes-hover'
  hover.setAttribute('role', 'tooltip')
  let hoverLine: number | null = null
  const hoverWidget: editor.IContentWidget = {
    getId: () => 'orca.codeExplainer.changeHover',
    getDomNode: () => hover,
    allowEditorOverflow: true,
    getPosition: () =>
      hoverLine === null
        ? null
        : {
            position: { lineNumber: hoverLine, column: 1 },
            preference: [
              monaco.editor.ContentWidgetPositionPreference.BELOW,
              monaco.editor.ContentWidgetPositionPreference.ABOVE
            ]
          }
  }
  instance.addContentWidget(hoverWidget)
  const hideHover = (): void => {
    if (hoverLine !== null) {
      hoverLine = null
      hover.hidden = true
      instance.layoutContentWidget(hoverWidget)
    }
  }
  hover.hidden = true
  const showHover = (block: ChangeBlock): void => {
    const old = (baseLines ?? []).slice(
      Math.max(0, block.oldStart - 1),
      block.oldStart - 1 + block.oldLines
    )
    const title = document.createElement('div')
    title.className = 'changes-hover-title'
    title.textContent =
      block.kind === 'added'
        ? `Added since the last commit (${block.newLines} ${block.newLines === 1 ? 'line' : 'lines'})`
        : block.kind === 'deleted'
          ? `Removed since the last commit (${block.oldLines} ${block.oldLines === 1 ? 'line' : 'lines'}):`
          : `Before, at the last commit (${block.oldLines} ${block.oldLines === 1 ? 'line' : 'lines'}):`
    hover.replaceChildren(title)
    if (old.length > 0) {
      const code = document.createElement('pre')
      code.className = 'changes-hover-code'
      const shown = old.slice(0, HOVER_MAX_LINES)
      code.textContent = shown.join('\n') || ' '
      hover.append(code)
      if (old.length > shown.length) {
        const more = document.createElement('div')
        more.className = 'changes-hover-more'
        more.textContent = `… ${old.length - shown.length} more`
        hover.append(more)
      }
    }
    const [from, to] = blockLines(block)
    hoverLine = block.kind === 'deleted' ? from : to
    hover.hidden = false
    instance.layoutContentWidget(hoverWidget)
  }
  instance.onMouseMove((event) => {
    const line = event.target.position?.lineNumber
    if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS || !line) {
      hideHover()
      return
    }
    const index = blockAt(blocks, line)
    if (index === -1) {
      hideHover()
    } else {
      showHover(blocks[index])
    }
  })
  instance.onMouseLeave(hideHover)

  // --- Decorations ---
  /** The gutter's colors (editor.css), for the overview ruler too. */
  const color = (name: string, fallback: string): string =>
    getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
  const draw = (): void => {
    const colors = {
      added: color('--changes-added', '#2ea043'),
      modified: color('--changes-modified', '#2090d3'),
      deleted: color('--changes-deleted', '#e5534b')
    }
    decorations.set(
      blocks.map((block) => {
        const [from, to] = blockLines(block)
        if (block.kind === 'deleted') {
          return {
            range: new monaco.Range(from, 1, from, 1),
            options: {
              linesDecorationsClassName: `changes-gutter changes-deleted${block.newStart === 0 ? ' changes-deleted-top' : ''}`,
              overviewRuler: {
                color: colors.deleted,
                position: monaco.editor.OverviewRulerLane.Left
              }
            }
          }
        }
        const kind = block.kind === 'added' ? 'added' : 'modified'
        return {
          range: new monaco.Range(from, 1, to, 1),
          options: {
            isWholeLine: true,
            className: `changes-line-${kind}`,
            linesDecorationsClassName: `changes-gutter changes-${kind}`,
            overviewRuler: {
              color: colors[kind],
              position: monaco.editor.OverviewRulerLane.Left
            }
          }
        }
      })
    )
  }

  // A theme switch changes the colors: `dark` on <html>.
  new MutationObserver(draw).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class']
  })

  const listeners: ((inBlock: boolean) => void)[] = []
  const blockListeners: (() => void)[] = []
  let inBlock = false
  /** A diff waiting for typing to pause. */
  let diffTimer: ReturnType<typeof setTimeout> | undefined
  const updateCursor = (): void => {
    const line = instance.getPosition()?.lineNumber ?? 1
    // While a diff is pending the blocks are old: the cursor is on a line just edited, which is a
    // change until the diff says otherwise, so the shortcut works on it at once (explaining runs
    // the pending diff first, `flush`).
    const now = (diffTimer !== undefined && baseLines !== null) || blockAt(blocks, line) !== -1
    if (now !== inBlock) {
      inBlock = now
      listeners.forEach((listener) => listener(now))
    }
    if (baseLines !== null) {
      showCount()
    }
  }

  const recompute = (): void => {
    if (baseLines === null || model.getLineCount() > MAX_DIFF_LINES) {
      blocks = []
    } else {
      // Line for line what Orca's diff view compares: its models' lines.
      blocks = diffLines(baseLines, model.getLinesContent())
    }
    draw()
    updateCursor()
    hideHover()
    blockListeners.forEach((listener) => listener())
    if (!revealedFirst && blocks.length > 0) {
      revealedFirst = true
      const [from, to] = blockLines(blocks[0])
      instance.revealLinesInCenterIfOutsideViewport(from, to)
      // The cursor starts in the first block, so "Change 1 of n" and Explain both apply to it.
      const position = instance.getPosition()
      if (!position || (position.lineNumber === 1 && position.column === 1)) {
        instance.setPosition({ lineNumber: from, column: 1 })
      }
    }
  }

  model.onDidChangeContent(() => {
    clearTimeout(diffTimer)
    diffTimer = setTimeout(() => {
      diffTimer = undefined
      recompute()
    }, DIFF_DELAY_MS)
    updateCursor()
  })
  /** Runs a diff still waiting for typing to pause, so the blocks match the buffer now. */
  const flush = (): void => {
    if (diffTimer !== undefined) {
      clearTimeout(diffTimer)
      diffTimer = undefined
      recompute()
    }
  }
  instance.onDidChangeCursorPosition(updateCursor)

  const go = (direction: 1 | -1): void => {
    const line = instance.getPosition()?.lineNumber ?? 1
    const index = stepBlock(blocks, line, direction)
    if (index === -1) {
      return
    }
    const [from, to] = blockLines(blocks[index])
    instance.setPosition({ lineNumber: from, column: 1 })
    instance.revealLinesInCenterIfOutsideViewport(from, to)
    instance.focus()
  }
  previous.addEventListener('click', () => go(-1))
  next.addEventListener('click', () => go(1))
  instance.addAction({
    id: 'orca.codeExplainer.nextChange',
    label: 'Go to next change',
    keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.F5],
    run: () => go(1)
  })
  instance.addAction({
    id: 'orca.codeExplainer.previousChange',
    label: 'Go to previous change',
    keybindings: [monaco.KeyMod.Alt | monaco.KeyMod.Shift | monaco.KeyCode.F5],
    run: () => go(-1)
  })

  const refresh = (): void => {
    const mine = ++generation
    const loading = setTimeout(() => {
      if (mine === generation && baseLines === null) {
        showNote('Checking changes since the last commit…')
      }
    }, LOADING_DELAY_MS)
    fetchBase()
      .then((base) => {
        if (mine !== generation) {
          return
        }
        baseInfo = null
        if (base === null) {
          // The file is not known yet (new or unsaved): no marks until it is.
          baseLines = null
          root.hidden = true
          recompute()
          return
        }
        const note = baseNote(base)
        if (note !== null) {
          baseLines = null
          recompute()
          showNote(note)
          return
        }
        baseLines = modelLines(base.text)
        baseInfo = { hash: fingerprintText(base.text).hash, head: base.head }
        clearTimeout(diffTimer)
        diffTimer = undefined
        recompute()
        if (model.getLineCount() > MAX_DIFF_LINES) {
          showNote(`No change marks: files over ${MAX_DIFF_LINES.toLocaleString()} lines are not compared.`)
        }
      })
      .catch((error: unknown) => {
        if (mine !== generation) {
          return
        }
        baseLines = null
        baseInfo = null
        recompute()
        showNote(`No change marks: ${error instanceof Error ? error.message : String(error)}`)
      })
      .finally(() => clearTimeout(loading))
  }

  return {
    refresh,
    touching: (startLine, endLine) => {
      flush()
      return blocksTouching(blocks, startLine, endLine)
    },
    atCursor: () => {
      flush()
      const index = blockAt(blocks, instance.getPosition()?.lineNumber ?? 1)
      return index === -1 ? null : blocks[index]
    },
    base: () => (baseLines === null ? null : baseInfo),
    onCursorInBlock: (listener) => {
      listeners.push(listener)
    },
    onBlocksChanged: (listener) => {
      blockListeners.push(listener)
    }
  }
}
