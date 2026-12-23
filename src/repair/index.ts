import type { RepairFixer, RepairPipeline, RepairReport } from '../types.js'
import { parseJsonIncrementally } from '../core/json-parser.js'

/**
 * Closes an unterminated JSON string by appending a closing quote.
 * If the buffer ends mid-escape (a trailing backslash), the dangling backslash
 * is removed first — otherwise the appended quote would become an escaped
 * quote and the string would remain open.
 */
export const closeUnterminatedStrings: RepairFixer = {
  id: 'close-unterminated-strings',
  description: 'Appends a closing double quote for an unterminated JSON string.',
  apply(buffer: string): { text: string; action: string } | null {
    let inString = false
    let escaped = false
    for (const ch of buffer) {
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === '"') inString = !inString
    }
    if (!inString) return null
    if (escaped) {
      return {
        text: buffer.slice(0, -1) + '"',
        action: 'removed a dangling escape backslash and closed the string',
      }
    }
    return { text: buffer + '"', action: 'closed an unterminated string' }
  },
}

/** Removes a trailing comma (with any trailing whitespace) before the end of input. */
export const removeTrailingComma: RepairFixer = {
  id: 'remove-trailing-comma',
  description: 'Removes a trailing comma left by a truncated stream.',
  apply(buffer: string): { text: string; action: string } | null {
    const trimmed = buffer.trimEnd()
    if (!trimmed.endsWith(',')) return null
    return {
      text: trimmed.slice(0, -1),
      action: 'removed a trailing comma',
    }
  },
}

/**
 * Appends the missing closing delimiters for every still-open container.
 * Refuses to act when the buffer ends inside a string — pair this fixer with
 * {@link closeUnterminatedStrings} (which runs first in the default pipeline).
 */
export const closeOpenContainers: RepairFixer = {
  id: 'close-open-containers',
  description: 'Appends the closing delimiters for still-open JSON objects and arrays.',
  apply(buffer: string): { text: string; action: string } | null {
    let inString = false
    let escaped = false
    const stack: string[] = []
    for (const ch of buffer) {
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === '"') {
        inString = !inString
        continue
      }
      if (inString) continue
      if (ch === '{' || ch === '[') stack.push(ch)
      else if (ch === '}' || ch === ']') stack.pop()
    }
    if (inString || stack.length === 0) return null
    const closers = stack
      .reverse()
      .map((open) => (open === '{' ? '}' : ']'))
      .join('')
    return { text: buffer + closers, action: `appended "${closers}" to close open containers` }
  },
}

/** The recommended default repair pipeline; all fixers are local and deterministic. */
export const defaultRepairPipeline: RepairPipeline = repairPipeline([
  closeUnterminatedStrings,
  removeTrailingComma,
  closeOpenContainers,
])

/**
 * Builds a bounded repair pipeline. Fixers run sequentially; the whole cycle
 * repeats at most twice (interactions between fixers are possible), and the
 * result must parse as a complete JSON value — otherwise the repair is
 * reported as failed (`null`).
 *
 * Repairs are *explicit and observable*: the returned repairs describe every
 * transformation that was applied. The pipeline never performs network I/O.
 */
export function repairPipeline(
  fixers: RepairFixer[],
  options: { maxPasses?: number } = {}
): RepairPipeline {
  const maxPasses = options.maxPasses ?? 2
  if (!Array.isArray(fixers) || fixers.length === 0) {
    throw new TypeError('repairPipeline requires at least one fixer')
  }
  return {
    apply(buffer: string): { text: string; repairs: RepairReport[] } | null {
      if (buffer.length === 0) return null
      let text = buffer
      const repairs: RepairReport[] = []
      for (let pass = 0; pass < maxPasses; pass++) {
        let changed = false
        for (const fixer of fixers) {
          const result = fixer.apply(text)
          if (result !== null) {
            text = result.text
            repairs.push({ fixer: fixer.id, action: result.action })
            changed = true
          }
        }
        if (!changed) break
      }
      const check = parseJsonIncrementally(text)
      if (check.status !== 'complete') return null
      return { text, repairs }
    },
  }
}
