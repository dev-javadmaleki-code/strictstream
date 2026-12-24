/**
 * Optional LangChain.js adapter: `langchainAdapter`.
 *
 * Translates a LangChain streaming response (`AsyncIterable<AIMessageChunk>`,
 * the shape returned by `model.stream()` and LangGraph nodes) into the
 * normalized delta events this library's pipeline consumes, so structured
 * streaming works on LangChain models without touching the pipeline:
 *
 * ```ts
 * import { createStrictStream } from 'strictstream'
 * import { langchainAdapter } from 'strictstream/langchain'
 *
 * const source = model.stream(prompt)             // AIMessageChunk stream
 * const events = createStrictStream({
 *   adapter: langchainAdapter(source),
 *   schema,                                       // partial validation, repair
 * })
 * for await (const event of events) { … }
 * ```
 *
 * This subpath is optional: `@langchain/core` is a peer dependency, marked
 * optional in `peerDependenciesMeta`. Import it explicitly.
 *
 * @module
 */
import type { AIMessageChunk } from '@langchain/core/messages'

import type { NormalizedDelta } from '../types.js'

/** Extract the text fragment of a chunk's content (string or blocks). */
function chunkText(chunk: AIMessageChunk): string {
  const { content } = chunk
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block)
    } else if (
      typeof block === 'object' &&
      block !== null &&
      'text' in block &&
      typeof (block as { text?: unknown }).text === 'string'
    ) {
      parts.push((block as { text: string }).text)
    }
  }
  return parts.join('')
}

/**
 * Normalize a LangChain `AIMessageChunk` stream into provider-neutral
 * `NormalizedDelta` events: text content becomes `text-delta` events;
 * tool-call fragments (`tool_call_chunks`) become `tool-call-start` (when id
 * or name is present) followed by `tool-call-delta` events, preserving the
 * chunk's index. Empty fragments are skipped, mirroring the other adapters.
 */
export async function* langchainAdapter(
  source: AsyncIterable<AIMessageChunk>
): AsyncGenerator<NormalizedDelta> {
  for await (const chunk of source) {
    const text = chunkText(chunk)
    if (text !== '') yield { type: 'text-delta', text }

    const chunks = chunk.tool_call_chunks ?? []
    for (const fragment of chunks) {
      const index = fragment.index ?? 0
      if (fragment.id !== undefined || fragment.name !== undefined) {
        yield {
          type: 'tool-call-start',
          index,
          ...(fragment.id !== undefined ? { id: fragment.id } : {}),
          ...(fragment.name !== undefined ? { name: fragment.name } : {}),
        }
      }
      if (typeof fragment.args === 'string' && fragment.args !== '') {
        yield { type: 'tool-call-delta', index, fragment: fragment.args }
      }
    }
  }
}
