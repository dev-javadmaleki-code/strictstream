/**
 * strictstream — provider-neutral streaming infrastructure for LLM
 * structured output.
 *
 * Turns fragmented LLM streaming responses (OpenAI, Anthropic, Gemini, or
 * custom sources) into validated, typed partial objects via incremental
 * JSON parsing — without waiting for the entire response.
 *
 * ```ts
 * import { createStrictStream, openaiAdapter, sseData } from 'strictstream'
 * import { z } from 'zod'
 *
 * const schema = z.object({
 *   location: z.string(),
 *   temperature: z.number(),
 * })
 *
 * const stream = createStrictStream({
 *   adapter: openaiAdapter(sseData(fetchBodyChunks)),
 *   schema,
 * })
 *
 * for await (const event of stream) {
 *   if (event.type === 'partial') console.log('partial', event.value)
 *   if (event.type === 'final') console.log('validated', event.value)
 * }
 * ```
 *
 * @packageDocumentation
 */

// Core pipeline
export { createStrictStream } from './core/pipeline.js'

// Incremental JSON parsing
export {
  IncrementalJsonParser,
  parseJsonIncrementally,
  type IncrementalJsonParserOptions,
  type JsonParseResult,
} from './core/json-parser.js'

// SSE parsing
export {
  SseParser,
  Utf8ChunkDecoder,
  decodeUtf8Chunks,
  sseData,
  sseMessages,
} from './core/sse-parser.js'

// Validation
export { resolveValidator, type FinalValidation, type PartialValidator } from './core/validation.js'

// Backpressure
export { StreamBuffer } from './core/backpressure.js'

// Repair architecture
export {
  closeOpenContainers,
  closeUnterminatedStrings,
  defaultRepairPipeline,
  removeTrailingComma,
  repairPipeline,
} from './repair/index.js'

// Provider adapters
export { openaiAdapter } from './adapters/openai.js'
export type {
  OpenAiChunkLike,
  OpenAiChoice,
  OpenAiDelta,
  OpenAiToolCallFragment,
} from './adapters/openai.js'
export { anthropicAdapter } from './adapters/anthropic.js'
export type { AnthropicEventLike } from './adapters/anthropic.js'
export { geminiAdapter } from './adapters/gemini.js'
export type {
  GeminiCandidateLike,
  GeminiChunkLike,
  GeminiFunctionCall,
  GeminiPartLike,
} from './adapters/gemini.js'
export { genericAdapter } from './adapters/generic.js'
export type { GenericDelta } from './adapters/generic.js'

// Errors
export {
  BackpressureError,
  JsonParseError,
  ProviderProtocolError,
  RepairFailedError,
  StrictStreamError,
  StreamAbortedError,
  StreamLimitError,
  UnsupportedSchemaError,
  ValidationFailedError,
  type StrictStreamErrorCode,
} from './core/errors.js'

// Types
export type {
  JsonParseStatus,
  NormalizedDelta,
  PartialStreamEvent,
  PartialValidation,
  RepairFixer,
  RepairPipeline,
  RepairReport,
  SseMessage,
  StandardSchemaV1,
  StreamBufferOptions,
  StreamLimits,
  StreamSelection,
  StrictStreamEvent,
  StrictStreamOptions,
  TextDeltaEvent,
  ToolCallDeltaEvent,
  ToolCallSelector,
  ToolCallStartEvent,
  ValidationIssue,
} from './types.js'
