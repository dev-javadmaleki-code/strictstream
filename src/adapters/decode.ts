import { ProviderProtocolError } from '../core/errors.js'

/** Sentinel returned when a data payload is the OpenAI `[DONE]` marker. */
export const DONE_SENTINEL = Symbol.for('strictstream.done')

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Short, safe preview of a payload fragment for error context. */
export function preview(value: string, max = 80): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`
}

/**
 * Decodes one stream item into a provider chunk object.
 *
 * Accepted item shapes:
 * - a chunk object (from an SDK / already-parsed JSON),
 * - a string (an SSE `data:` payload, parsed as JSON).
 *
 * String items that are the OpenAI `[DONE]` marker yield {@link DONE_SENTINEL}.
 */
export function decodePayload(
  item: unknown,
  context: { provider: string; index: number }
): unknown {
  if (typeof item === 'string') {
    if (item === '[DONE]') return DONE_SENTINEL
    try {
      return JSON.parse(item)
    } catch {
      throw new ProviderProtocolError(`${context.provider}: received a non-JSON data line`, {
        ...context,
        preview: preview(item),
      })
    }
  }
  return item
}
