import type { NormalizedDelta, ToolCallStartEvent } from '../types.js'
import { ProviderProtocolError } from '../core/errors.js'
import { decodePayload, isRecord, preview } from './decode.js'

/**
 * Gemini `streamGenerateContent` chunk shapes (SSE flavor).
 * Reference: https://ai.google.dev/api/generate-content
 */
export interface GeminiFunctionCall {
  name?: string
  args?: Record<string, unknown>
}

export interface GeminiPartLike {
  text?: string
  thought?: unknown
  thoughtSignature?: unknown
  functionCall?: GeminiFunctionCall
}

export interface GeminiCandidateLike {
  content?: { parts?: GeminiPartLike[] }
  finishReason?: string
}

export interface GeminiChunkLike {
  candidates?: GeminiCandidateLike[]
  promptFeedback?: Record<string, unknown>
  usageMetadata?: Record<string, unknown>
}

/**
 * Normalizes Gemini streaming chunks:
 *
 * - `candidates[].content.parts[].text` → text deltas,
 * - `parts[].functionCall` → a tool-call start plus a *single complete*
 *   argument fragment. Gemini transmits function-call arguments as a
 *   complete JSON object inside one part, not as incremental fragments —
 *   the adapter serializes it once so downstream parsing is uniform.
 *
 * Chunks without candidates (prompt feedback, usage metadata) are ignored.
 * `thought` / `thoughtSignature` parts are ignored by design.
 */
export async function* geminiAdapter(
  source: AsyncIterable<unknown>
): AsyncGenerator<NormalizedDelta> {
  let chunkIndex = 0
  let nextToolIndex = 0
  for await (const item of source) {
    const chunk = decodePayload(item, { provider: 'gemini', index: chunkIndex })
    chunkIndex++
    if (!isRecord(chunk)) {
      throw new ProviderProtocolError('gemini: expected a chunk object', {
        chunkIndex: chunkIndex - 1,
        received: typeof chunk,
      })
    }
    const candidates = chunk.candidates
    if (!Array.isArray(candidates)) continue // promptFeedback / usageMetadata chunks
    for (const candidate of candidates) {
      if (!isRecord(candidate)) {
        throw new ProviderProtocolError('gemini: malformed candidate entry', {
          chunkIndex: chunkIndex - 1,
          preview: preview(JSON.stringify(candidate)),
        })
      }
      const content = candidate.content
      const parts = isRecord(content) && Array.isArray(content.parts) ? content.parts : []
      for (const part of parts) {
        if (!isRecord(part)) {
          throw new ProviderProtocolError('gemini: malformed part entry', {
            chunkIndex: chunkIndex - 1,
          })
        }
        if (typeof part.text === 'string' && part.text !== '') {
          yield { type: 'text-delta', text: part.text }
        }
        const functionCall = part.functionCall
        if (isRecord(functionCall)) {
          const index = nextToolIndex++
          const start: ToolCallStartEvent = { type: 'tool-call-start', index }
          if (typeof functionCall.name === 'string') start.name = functionCall.name
          yield start
          if (isRecord(functionCall.args)) {
            const fragment = JSON.stringify(functionCall.args)
            if (fragment !== '') {
              yield { type: 'tool-call-delta', index, fragment }
            }
          }
        }
      }
    }
  }
}
