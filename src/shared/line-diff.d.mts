export type ChangeKind = 'added' | 'modified' | 'deleted'
export type ChangeBlock = {
  kind: ChangeKind
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
}
export function splitLines(text: string): string[]
export function diffLines(oldText: string, newText: string): ChangeBlock[]
export function blockLines(block: ChangeBlock): [number, number]
export function blocksTouching(blocks: ChangeBlock[], startLine: number, endLine: number): ChangeBlock[]
export function blockAt(blocks: ChangeBlock[], line: number): number
