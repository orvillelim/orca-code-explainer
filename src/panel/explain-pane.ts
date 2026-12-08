import { answerBody, type AnswerContext } from './answer-markdown'
import { SUGGESTIONS, type ConversationSnapshot, type Provider, type Turn } from '../protocol'
import { SOURCE_FIRST_HINT } from './panel-view'

export type ExplainPaneActions = {
  /** `shown` is what the transcript shows for a long prompt, such as a suggestion's label. */
  ask: (text: string, shown?: string) => void
  cancel: () => void
  reset: (provider: Provider) => void
  /** A walkthrough step's lines in the file the answer is about; null clears the highlight. */
  onStepLines: (relativePath: string | null, lines: [number, number] | null) => void
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) {
    node.textContent = text
  }
  return node
}

function turnNode(turn: Turn, context: AnswerContext): HTMLElement {
  const node = element('article', `turn turn-${turn.role} turn-${turn.status}`)
  if (turn.role === 'user') {
    if (turn.selection) {
      const { relativePath, startLine, endLine } = turn.selection
      node.append(
        element(
          'div',
          'turn-source',
          `${relativePath}:${startLine}${endLine === startLine ? '' : `–${endLine}`}`
        )
      )
    }
    node.append(element('div', 'turn-text', turn.text))
    return node
  }
  if (turn.tools.length > 0) {
    const tools = element('details', 'turn-tools')
    tools.append(element('summary', '', `Read ${turn.tools.length} project item(s)`))
    for (const tool of turn.tools) {
      tools.append(element('div', 'turn-tool', tool))
    }
    node.append(tools)
  }
  const body = turn.text
    ? answerBody(turn.id, turn.text, turn.status !== 'streaming', context)
    : element('div', 'turn-markdown')
  if (!turn.text && turn.status === 'streaming') {
    body.append(element('p', 'muted', 'Thinking…'))
  }
  node.append(body)
  if (turn.status === 'cancelled') {
    node.append(element('div', 'turn-note', 'Stopped.'))
  }
  return node
}

/** Shown in place of the transcript while there is nothing to draw. */
export const EMPTY_CONVERSATION =
  'Highlight code in a Code Explainer editor and pick Explain, Break it down, Call hierarchy or Interactive. The answer shows here, and you can ask follow-ups.'

/** The conversation in the Code Explainer tab: transcript, suggested questions and a composer. */
export function createExplainPane(root: HTMLElement, actions: ExplainPaneActions) {
  const header = element('header', 'pane-header')
  const title = element('div', 'pane-title', 'Code Explainer')
  const provider = element('select', 'pane-select')
  provider.title = 'Agent: picking another starts a new conversation with it'
  for (const [value, label] of [
    ['claude', 'Claude Code'],
    ['codex', 'Codex']
  ] as const) {
    const option = element('option', '', label)
    option.value = value
    provider.append(option)
  }
  // The pane's own zoom (see editor-zoom.ts); the editor zooms separately.
  const zoomGroup = element('div', 'pane-zoom')
  zoomGroup.hidden = true
  const zoomOut = element('button', 'pane-button pane-icon', '−')
  zoomOut.type = 'button'
  zoomOut.title = 'Zoom this tab out (⌘⌥- or ⌘ + scroll over it)'
  const zoomLabel = element('button', 'pane-button pane-zoom-level', '100%')
  zoomLabel.type = 'button'
  zoomLabel.title = 'Reset this tab’s zoom (⌘⌥0)'
  const zoomIn = element('button', 'pane-button pane-icon', '+')
  zoomIn.type = 'button'
  zoomIn.title = 'Zoom this tab in (⌘⌥= or ⌘ + scroll over it)'
  zoomGroup.append(zoomOut, zoomLabel, zoomIn)
  const reset = element('button', 'pane-button', 'New')
  reset.type = 'button'
  reset.title = 'New conversation'
  header.append(title, provider, reset)

  const fileLabel = element('div', 'pane-file')
  const transcript = element('div', 'pane-transcript')
  const error = element('div', 'pane-error')
  error.hidden = true
  const suggestions = element('div', 'pane-suggestions')
  for (const suggestion of SUGGESTIONS) {
    const chip = element('button', 'pane-chip', suggestion.label)
    chip.type = 'button'
    chip.addEventListener('click', () =>
      actions.ask(suggestion.prompt ?? suggestion.label, suggestion.label)
    )
    suggestions.append(chip)
  }
  const composer = element('form', 'pane-composer')
  const input = element('textarea', 'pane-input')
  input.rows = 2
  input.placeholder = 'Ask a follow-up…'
  const send = element('button', 'pane-button pane-primary', 'Send')
  send.type = 'submit'
  const stop = element('button', 'pane-button', 'Stop')
  stop.type = 'button'
  composer.append(input, send, stop)
  const footer = element('div', 'pane-footer')
  const notice = element('div', 'pane-notice')
  notice.hidden = true
  const subheader = element('div', 'pane-subheader')
  subheader.append(fileLabel, zoomGroup)
  root.append(header, subheader, notice, transcript, error, suggestions, composer, footer)

  let busy = false
  // Follows the newest answer until the reader scrolls up, and again once they scroll back down.
  // Why tracked, not measured at each render: a page drawn while the tab is hidden has no height.
  let stickToEnd = true
  const scrollToEnd = (): void => {
    transcript.scrollTop = transcript.scrollHeight
  }
  // Why only an upward scroll unpins: content that grows (a diagram drawing) before the scroll
  // event of our own `scrollToEnd` arrives would otherwise read as the reader leaving the end.
  let lastTop = 0
  transcript.addEventListener('scroll', () => {
    const top = transcript.scrollTop
    if (transcript.clientHeight > 0) {
      if (transcript.scrollHeight - top - transcript.clientHeight < 24) {
        stickToEnd = true
      } else if (top < lastTop) {
        stickToEnd = false
      }
    }
    lastTop = top
  })
  // Shown again, the sidebar resized, or the last answer's diagram drew: keep it in view.
  const followSize = new ResizeObserver(() => {
    if (stickToEnd) {
      scrollToEnd()
    }
  })
  const submit = (): void => {
    const text = input.value.trim()
    if (text && !busy) {
      input.value = ''
      actions.ask(text)
    }
  }
  composer.addEventListener('submit', (event) => {
    event.preventDefault()
    submit()
  })
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      submit()
    }
  })
  stop.addEventListener('click', () => actions.cancel())
  const chosenProvider = (): Provider => (provider.value === 'codex' ? 'codex' : 'claude')
  reset.addEventListener('click', () => actions.reset(chosenProvider()))
  // The agents cannot continue each other's sessions, so switching starts a new conversation.
  provider.addEventListener('change', () => actions.reset(chosenProvider()))

  const pane = {
    render(snapshot: ConversationSnapshot): void {
      busy = snapshot.busy
      root.classList.toggle('pane-busy', snapshot.busy)
      provider.disabled = false
      reset.disabled = false
      composer.hidden = false
      // Each answer is about the file of the selection that asked for it.
      let relativePath: string | null = null
      transcript.replaceChildren(
        ...snapshot.turns.map((turn) => {
          if (turn.role === 'user') {
            relativePath = turn.selection?.relativePath ?? relativePath
          }
          return turnNode(turn, {
            relativePath,
            ask: (text) => !busy && actions.ask(text),
            onStepLines: actions.onStepLines
          })
        })
      )
      if (snapshot.turns.length === 0) {
        transcript.append(
          element('p', 'pane-empty', EMPTY_CONVERSATION),
          element('p', 'pane-empty pane-hint', SOURCE_FIRST_HINT)
        )
      }
      const asked = [...snapshot.turns].reverse().find((turn) => turn.selection)?.selection
      fileLabel.textContent = asked
        ? `${asked.relativePath}:${asked.startLine}${asked.endLine === asked.startLine ? '' : `–${asked.endLine}`}`
        : ''
      fileLabel.title = fileLabel.textContent
      followSize.disconnect()
      followSize.observe(transcript)
      if (transcript.lastElementChild) {
        followSize.observe(transcript.lastElementChild)
      }
      if (stickToEnd) {
        scrollToEnd()
      }
      provider.value = snapshot.provider
      error.hidden = snapshot.error === null
      error.textContent = snapshot.error ?? ''
      suggestions.hidden = snapshot.busy || snapshot.turns.length === 0
      send.disabled = snapshot.busy
      stop.hidden = !snapshot.busy
      footer.textContent = snapshot.instructionFiles.length
        ? `Instructions: ${snapshot.instructionFiles.join(', ')}`
        : ''
    },
    /** Shows the newest answer and follows it again (another workspace's conversation). */
    scrollToEnd(): void {
      stickToEnd = true
      scrollToEnd()
    },
    /** The header's title: the workspace whose conversation this is. */
    setTitle(text: string, tooltip = text): void {
      title.textContent = text
      title.title = tooltip
    },
    /**
     * Shows `message` in place of the conversation (loading, no workspace), without the
     * composer and controls, until the next `render`.
     */
    showPlaceholder(message: string): void {
      busy = false
      root.classList.remove('pane-busy')
      transcript.replaceChildren(element('p', 'pane-empty', message))
      error.hidden = true
      suggestions.hidden = true
      composer.hidden = true
      provider.disabled = true
      reset.disabled = true
      fileLabel.textContent = ''
      footer.textContent = ''
    },
    /** A one-line note above the transcript, such as why the tab did not open by itself. */
    setNotice(message: string | null): void {
      notice.hidden = message === null
      notice.textContent = message ?? ''
    },
    /** Shows the zoom buttons, which call `zoom`; `percent` is the current zoom. */
    enableZoom(zoom: (direction: 'in' | 'out' | 'reset') => void): (percent: number) => void {
      zoomGroup.hidden = false
      zoomOut.addEventListener('click', () => zoom('out'))
      zoomIn.addEventListener('click', () => zoom('in'))
      zoomLabel.addEventListener('click', () => zoom('reset'))
      return (percent) => {
        zoomLabel.textContent = `${percent}%`
      }
    },
    showError(message: string): void {
      error.hidden = false
      error.textContent = message
    }
  }
  return pane
}
