import type { NormalizedDelta, ToolCallStartEvent } from '../types.js'
import { ProviderProtocolError } from '../core/errors.js'
import { DONE_SENTINEL, decodePayload, isRecord, preview } from './decode.js'

/**
 * OpenAI Chat Completions streaming chunk shapes.
 * Reference: https://platform.openai.com/docs/api-reference/chat/streaming
 */
export interface OpenAiToolCallFragment {
  index?: number
  id?: string
  type?: string
  function?: { name?: string; arguments?: string }
}

export interface OpenAiDelta {
  role?: string
  content?: string | null
  refusal?: string | null
  tool_calls?: OpenAiToolCallFragment[]
}

export interface OpenAiChoice {
  index?: number
  delta?: OpenAiDelta
  finish_reason?: string | null
}

export interface OpenAiChunkLike {
  id?: string
  object?: string
  choices?: OpenAiChoice[]
  usage?: Record<string, unknown>
}

/**
 * Normalizes OpenAI chat streaming chunks:
 *
 * - `choices[].delta.content` → text deltas (including refusal text),
 * - `choices[].delta.tool_calls[]` → tool-call start events (on the first
 *   fragment carrying `id`/`name`) and argument fragments.
 *
 * Chunks without a `choices` array (e.g. the final usage chunk emitted when
 * `stream_options: { include_usage: true }` is set) are ignored.
 */
export async function* openaiAdapter(
  source: AsyncIterable<unknown>
): AsyncGenerator<NormalizedDelta> {
  let chunkIndex = 0
  const startedTools = new Set<number>()
  for await (const item of source) {
    const chunk = decodePayload(item, { provider: 'openai', index: chunkIndex })
    chunkIndex++
    if (chunk === DONE_SENTINEL) return
    if (!isRecord(chunk)) {
      throw new ProviderProtocolError('openai: expected a chunk object', {
        chunkIndex: chunkIndex - 1,
        received: typeof chunk,
      })
    }
    const choices = chunk.choices
    if (!Array.isArray(choices)) continue // usage-only or keep-alive chunk
    for (const choice of choices) {
      if (!isRecord(choice)) {
        throw new ProviderProtocolError('openai: malformed entry in choices', {
          chunkIndex: chunkIndex - 1,
          preview: preview(JSON.stringify(choice)),
        })
      }
      const delta = isRecord(choice.delta) ? choice.delta : undefined
      if (delta === undefined) continue
      if (typeof delta.refusal === 'string' && delta.refusal !== '') {
        yield { type: 'text-delta', text: delta.refusal }
      }
      if (typeof delta.content === 'string' && delta.content !== '') {
        yield { type: 'text-delta', text: delta.content }
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const fragment of delta.tool_calls) {
          if (!isRecord(fragment)) {
            throw new ProviderProtocolError('openai: malformed tool_calls entry', {
              chunkIndex: chunkIndex - 1,
            })
          }
          const index = typeof fragment.index === 'number' ? fragment.index : 0
          const fn = isRecord(fragment.function) ? fragment.function : undefined
          if (
            typeof fragment.id === 'string' ||
            (fn !== undefined && typeof fn.name === 'string')
          ) {
            const start: ToolCallStartEvent = { type: 'tool-call-start', index }
            if (typeof fragment.id === 'string') start.id = fragment.id
            if (fn !== undefined && typeof fn.name === 'string') start.name = fn.name
            startedTools.add(index)
            yield start
          }
          const args = fn !== undefined ? fn.arguments : undefined
          if (typeof args === 'string' && args !== '') {
            if (!startedTools.has(index)) {
              // Some OpenAI-compatible gateways skip the id/name fragment.
              startedTools.add(index)
              yield { type: 'tool-call-start', index }
            }
            yield { type: 'tool-call-delta', index, fragment: args }
          }
        }
      }
    }
  }
}
