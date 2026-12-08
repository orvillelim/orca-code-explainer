/** What the editor says when the sidebar could not be switched to the tab by itself. */
export const REVEAL_FAILED_NOTICE = 'Answer is in the Code Explainer tab in the right sidebar.'

/**
 * A one-line note over the editor's corner: why an explain did not start, or that its answer is
 * in the tab when Orca could not show the tab. `revealTab` asks the worker to try again.
 */
export function createEditorNotice(root: HTMLElement, revealTab: () => Promise<unknown>) {
  const text = document.createElement('span')
  text.className = 'editor-notice-text'
  const showTab = document.createElement('button')
  showTab.type = 'button'
  showTab.className = 'pane-button'
  showTab.textContent = 'Show tab'
  showTab.title = 'Show the Code Explainer tab in the right sidebar'
  const dismiss = document.createElement('button')
  dismiss.type = 'button'
  dismiss.className = 'pane-button pane-icon'
  dismiss.textContent = '×'
  dismiss.title = 'Dismiss'
  root.append(text, showTab, dismiss)
  root.hidden = true

  const hide = (): void => {
    root.hidden = true
  }
  dismiss.addEventListener('click', hide)
  showTab.addEventListener('click', () => {
    showTab.disabled = true
    void revealTab()
      .then(hide)
      .catch((error: unknown) => {
        text.textContent = `${REVEAL_FAILED_NOTICE} (${error instanceof Error ? error.message : String(error)})`
      })
      .finally(() => {
        showTab.disabled = false
      })
  })
  return {
    show(message: string, options: { showTab?: boolean } = {}): void {
      text.textContent = message
      text.title = message
      showTab.hidden = !options.showTab
      root.hidden = false
    },
    hide
  }
}
