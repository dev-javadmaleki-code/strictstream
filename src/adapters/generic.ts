import type { NormalizedDelta } from '../types.js'
import { ProviderProtocolError } from '../core/errors.js'
import { isRecord } from './decode.js'

/** Input accepted by {@link genericAdapter}. */
export type GenericDelta =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; index?: number; id?: string; name?: string; fragment: string }

/**
 * Normalizes generic, provider-agnostic delta objects emitted by any async
 * iterable — SDKs, custom transports, or test doubles. Useful when a provider
 * is not directly supported but can be mapped to text/tool-call fragments.
 */
export async function* genericAdapter(
  source: AsyncIterable<unknown>
): AsyncGenerator<NormalizedDelta> {
  let itemIndex = 0
  for await (const item of source) {
    itemIndex++
    if (!isRecord(item) || (item.type !== 'text' && item.type !== 'tool-call')) {
      throw new ProviderProtocolError(
        'generic: input must be { type: "text", text } or { type: "tool-call", fragment } objects',
        { itemIndex: itemIndex - 1, receivedType: typeof item }
      )
    }
    if (item.type === 'text') {
      if (typeof item.text !== 'string' || item.text === '') {
        throw new ProviderProtocolError('generic: text input requires a non-empty text string', {
          itemIndex: itemIndex - 1,
        })
      }
      yield { type: 'text-delta', text: item.text }
      continue
    }
    if (typeof item.fragment !== 'string' || item.fragment === '') {
      throw new ProviderProtocolError(
        'generic: tool-call input requires a non-empty fragment string',
        { itemIndex: itemIndex - 1 }
      )
    }
    const index = typeof item.index === 'number' ? item.index : 0
    if (item.id !== undefined || item.name !== undefined) {
      yield {
        type: 'tool-call-start',
        index,
        id: typeof item.id === 'string' ? item.id : undefined,
        name: typeof item.name === 'string' ? item.name : undefined,
      }
    }
    yield { type: 'tool-call-delta', index, fragment: item.fragment }
  }
}
