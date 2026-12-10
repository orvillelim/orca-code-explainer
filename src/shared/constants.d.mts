import type { Suggestion } from '../models/protocol'

export const BASE_FONT_SIZE: number
export const WHEEL_STEP_PX: number
export const ZOOM_KEY_CODES: Readonly<Record<'in' | 'out' | 'reset', readonly string[]>>
export const MAX_CHANGE_BLOCKS: number
export const CURSOR_IN_CHANGE: string
export const REVEAL_FAILED_NOTICE: string
export const SUGGESTIONS: readonly Suggestion[]
export const SOURCE_FIRST_HINT: string
export const SPAWN_ERRORS: ReadonlySet<string>
