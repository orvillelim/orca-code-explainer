// Fixed values shared by more than one file, and the zoom's tunable values. Plain JS with a .d.mts
// beside it, so the worker can import it without a build.
import { BREAKDOWN_DIAGRAM_PROMPT, CALL_TREE_PROMPT } from '../explain-modes.mjs'

// Zoom (src/shared/zoom.ts, and the editor's and the tab's zoom).

/** Orca's default editor font size, which zoom level 0 means. */
export const BASE_FONT_SIZE = 13
/** Scroll distance per zoom step, so a trackpad pinch does not jump several sizes at once. */
export const WHEEL_STEP_PX = 40
/** The keys (`KeyboardEvent.code`) that zoom in, out and back to 100% with Cmd/Ctrl + Option/Alt. */
export const ZOOM_KEY_CODES = Object.freeze({
  in: Object.freeze(['Equal', 'NumpadAdd']),
  out: Object.freeze(['Minus', 'NumpadSubtract']),
  reset: Object.freeze(['Digit0', 'Numpad0'])
})

// Explaining a change (the editor frame and the worker).

/** At most this many changed blocks go with one explain; the worker refuses more. */
export const MAX_CHANGE_BLOCKS = 50

// The editor frame.

/** Context key: the cursor is in a block changed since the last commit (set by main.ts). */
export const CURSOR_IN_CHANGE = 'codeExplainerCursorInChange'
/** What the editor says when the sidebar could not be switched to the tab by itself. */
export const REVEAL_FAILED_NOTICE = 'Answer is in the Code Explainer tab in the right sidebar.'

// The Code Explainer tab.

/** The suggested follow-up chips under the conversation. */
export const SUGGESTIONS = [
  { label: 'Show the call tree', prompt: CALL_TREE_PROMPT },
  { label: 'Show the breakdown diagram', prompt: BREAKDOWN_DIAGRAM_PROMPT },
  { label: 'Why was it designed this way?' },
  { label: 'What does it depend on, and what depends on it?' },
  { label: 'Which edge cases can break it?' }
]

/**
 * Under the empty conversation: why highlighting code in a common file can show no menu. Orca keeps
 * these types for its own Source editor and opens them there first, in every new tab.
 */
export const SOURCE_FIRST_HINT =
  'Orca opens .ts, .js, .json, .md and similar files in Source first. Pick Code Explainer beside Source at the top of the file\'s tab.'

// The worker.

/**
 * `execFile` codes that mean a program (git, or Orca's CLI) could not start at all. Orca's CLI then
 * tries its next candidate path.
 */
export const SPAWN_ERRORS = new Set(['ENOENT', 'EACCES', 'ENOTDIR'])
