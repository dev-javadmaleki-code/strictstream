import type { NormalizedDelta, ToolCallStartEvent } from '../types.js'
import { ProviderProtocolError } from '../core/errors.js'
import { decodePayload, isRecord, preview } from './decode.js'

/**
 * Anthropic Messages API streaming event shapes.
 * Reference: https://docs.claude.com/en/api/streaming
 */
export interface AnthropicEventLike {
  type: string
  index?: number
  content_block?: { type: string; id?: string; name?: string }
  delta?: {
    type: string
    text?: string
    partial_json?: string
    thinking?: string
    signature?: string
  }
  error?: { type?: string; message?: string }
}

/**
 * Normalizes Anthropic streaming events:
 *
 * - `content_block_start` with a `tool_use` block → tool-call start
 *   (block indexes are remapped to dense tool indexes),
 * - `content_block_delta` with `input_json_delta` → tool-call argument
 *   fragments (partial JSON strings, per Anthropic's fine-grained tool
 *   streaming),
 * - `content_block_delta` with `text_delta` → text deltas,
 * - `thinking_delta` / `signature_delta` → ignored by design (they carry
 *   reasoning content, not structured output),
 * - `message_stop` → terminates the stream.
 */
export async function* anthropicAdapter(
  source: AsyncIterable<unknown>
): AsyncGenerator<NormalizedDelta> {
  const toolIndexByBlock = new Map<number, number>()
  let nextToolIndex = 0
  let eventIndex = 0
  for await (const item of source) {
    const event = decodePayload(item, { provider: 'anthropic', index: eventIndex })
    eventIndex++
    if (!isRecord(event)) {
      throw new ProviderProtocolError('anthropic: expected an event object', {
        eventIndex: eventIndex - 1,
        received: typeof event,
        preview: typeof event === 'string' ? preview(event) : undefined,
      })
    }
    const type = event.type
    if (type === 'content_block_start') {
      const block = event.content_block
      if (isRecord(block) && block.type === 'tool_use') {
        const toolIndex = nextToolIndex++
        const blockIndex = typeof event.index === 'number' ? event.index : toolIndex
        toolIndexByBlock.set(blockIndex, toolIndex)
        const start: ToolCallStartEvent = { type: 'tool-call-start', index: toolIndex }
        if (typeof block.id === 'string') start.id = block.id
        if (typeof block.name === 'string') start.name = block.name
        yield start
      }
      continue
    }
    if (type === 'content_block_delta') {
      const delta = event.delta
      if (!isRecord(delta)) {
        throw new ProviderProtocolError('anthropic: content_block_delta without a delta object', {
          eventIndex: eventIndex - 1,
        })
      }
      if (delta.type === 'text_delta') {
        if (typeof delta.text === 'string' && delta.text !== '') {
          yield { type: 'text-delta', text: delta.text }
        }
        continue
      }
      if (delta.type === 'input_json_delta') {
        const blockIndex = typeof event.index === 'number' ? event.index : -1
        const toolIndex = toolIndexByBlock.get(blockIndex)
        if (toolIndex === undefined) {
          throw new ProviderProtocolError(
            'anthropic: input_json_delta for an unknown or non-tool content block',
            { eventIndex: eventIndex - 1, blockIndex }
          )
        }
        if (typeof delta.partial_json === 'string' && delta.partial_json !== '') {
          yield { type: 'tool-call-delta', index: toolIndex, fragment: delta.partial_json }
        }
        continue
      }
      // thinking_delta / signature_delta: deliberately ignored.
      continue
    }
    if (type === 'error') {
      const error = isRecord(event.error) ? event.error : undefined
      throw new ProviderProtocolError('anthropic: provider reported an error event', {
        eventIndex: eventIndex - 1,
        message:
          error !== undefined && typeof error.message === 'string' ? error.message : undefined,
        providerErrorType:
          error !== undefined && typeof error.type === 'string' ? error.type : undefined,
      })
    }
    if (type === 'message_stop') return
    // message_start / message_delta / ping / content_block_stop / future
    // event types: ignored.
  }
}
