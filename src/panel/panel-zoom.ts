import { BASE_FONT_SIZE } from '../shared/constants.mjs'
import { listenForZoom, persistedZoom, type Zoom } from '../shared/zoom'

/**
 * The tab's own zoom: the conversation scales as a whole, as a browser zoom does. Cmd/Ctrl +
 * Option/Alt + `=` `-` `0`, Cmd/Ctrl + scroll, or the buttons in the tab's header.
 */
export function installPaneZoom(): Zoom {
  const zoom = persistedZoom('paneZoomLevel', (fontSize) => {
    document.documentElement.style.setProperty('--pane-zoom', String(fontSize / BASE_FONT_SIZE))
  })
  listenForZoom(zoom)
  return zoom
}
