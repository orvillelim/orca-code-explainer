// How a text splits into lines. No imports, so the worker (which runs without node_modules in
// the installed plugin) can share it with the editor.

/** Lines as compared: CRLF and a BOM are ignored, and a final newline ends the last line. */
export function splitLines(text) {
  if (!text) {
    return []
  }
  const lines = text.replace(/^﻿/, '').split(/\r?\n/)
  if (lines[lines.length - 1] === '') {
    lines.pop()
  }
  return lines
}

/**
 * Lines as a Monaco model holds them (what Orca's diff view compares): any line break ends a line,
 * a BOM is dropped, and text ending in a line break has an empty last line.
 */
export function modelLines(text) {
  return text.replace(/^﻿/, '').split(/\r\n|\r|\n/)
}
