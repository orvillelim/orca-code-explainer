import type { editor } from 'monaco-editor'
import { BASE_FONT_SIZE } from '../shared/constants.mjs'
import { listenForZoom, persistedZoom } from '../shared/zoom'

/** Scales the selection menu with the editor's font size. */
export function setHintScale(fontSize: number): void {
  document.documentElement.style.setProperty('--hint-zoom', String(fontSize / BASE_FONT_SIZE))
}

/**
 * The editor's own zoom, saved and shared by every Code Explainer editor.
 * `editorZoomedByOrca`: this Orca reports its own editor zoom (Cmd/Ctrl + `=`), so the editor
 * follows that instead and the plugin adds none.
 */
export function installEditorZoom(options: {
  instance: editor.IStandaloneCodeEditor
  editorZoomedByOrca: boolean
}): void {
  listenForZoom(
    options.editorZoomedByOrca
      ? null
      : persistedZoom('editorZoomLevel', (fontSize) => {
          options.instance.updateOptions({ fontSize })
          setHintScale(fontSize)
        })
  )
}
