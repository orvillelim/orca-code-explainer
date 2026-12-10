// Fixed values shared by more than one file. Plain JS with a .d.mts beside it, so the worker can
// import it without a build.
import { BREAKDOWN_DIAGRAM_PROMPT, CALL_TREE_PROMPT } from '../explain-modes.mjs'

/** The suggested follow-up chips under the conversation. */
export const SUGGESTIONS = [
  { label: 'Show the call tree', prompt: CALL_TREE_PROMPT },
  { label: 'Show the breakdown diagram', prompt: BREAKDOWN_DIAGRAM_PROMPT },
  { label: 'Why was it designed this way?' },
  { label: 'What does it depend on, and what depends on it?' },
  { label: 'Which edge cases can break it?' }
]
