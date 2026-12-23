import type { SseMessage } from '../types.js'

/**
 * Incremental, stateful Server-Sent Events parser.
 *
 * Implements the event-stream parsing algorithm of the WHATWG HTML
 * specification: field extraction (`event`, `data`, `id`, `retry`), comment
 * lines, unknown-field tolerance, single-leading-space stripping, CRLF / LF /
 * CR line terminators split across chunk boundaries, and BOM handling.
 *
 * The parser is purely textual. Use {@link Utf8ChunkDecoder} to convert byte
 * chunks (e.g. from `fetch` body readers) into strings without corrupting
 * multi-byte UTF-8 sequences split across chunk boundaries.
 */
export class SseParser {
  private lineBuffer = ''
  private dataLines: string[] = []
  private eventField: string | undefined
  private idField: string | undefined
  private retryField: number | undefined
  private sawFirstLine = false
  private pendingCr = false

  /** Feed a string chunk; returns every complete message extracted from it. */
  push(chunk: string): SseMessage[] {
    let input = chunk
    if (this.pendingCr) {
      // A trailing `\r` was held back: a following `\n` completes the pair,
      // anything else means the `\r` alone terminated the previous line.
      this.pendingCr = false
      if (input.startsWith('\n')) input = input.slice(1)
    }
    this.lineBuffer += input
    const out: SseMessage[] = []
    // Guard against pathological chunk sizes; each iteration consumes input.
    let guard = 0
    const maxIterations = this.lineBuffer.length + 2
    while (this.lineBuffer.length > 0 && guard++ < maxIterations) {
      const br = findLineBreak(this.lineBuffer)
      if (br === null) {
        if (this.lineBuffer.endsWith('\r')) {
          // A trailing lone `\r` definitely terminates the line before it;
          // whether a `\n` follows only affects the next chunk.
          const line = this.lineBuffer.slice(0, -1)
          this.lineBuffer = ''
          this.pendingCr = true
          this.processLine(line, out)
        }
        break
      }
      const line = this.lineBuffer.slice(0, br.index)
      this.lineBuffer = this.lineBuffer.slice(br.index + br.length)
      this.processLine(line, out)
    }
    return out
  }

  /** Signal end of input; flushes a trailing line without a terminator. */
  end(): SseMessage[] {
    const out: SseMessage[] = []
    this.pendingCr = false
    if (this.lineBuffer.length > 0) {
      const line = this.lineBuffer
      this.lineBuffer = ''
      this.processLine(line, out)
    }
    this.dispatchIfPending(out)
    return out
  }

  private processLine(line: string, out: SseMessage[]): void {
    if (!this.sawFirstLine) {
      this.sawFirstLine = true
      if (line.charCodeAt(0) === 0xfeff) line = line.slice(1)
    }
    if (line === '') {
      this.dispatchIfPending(out)
      return
    }
    if (line.startsWith(':')) return // comment
    const colon = line.indexOf(':')
    const name = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (name === 'data') {
      this.dataLines.push(value)
    } else if (name === 'event') {
      this.eventField = value
    } else if (name === 'id') {
      // Per spec: ids containing the NULL character are ignored.
      if (!value.includes('\u0000')) this.idField = value
    } else if (name === 'retry') {
      if (/^\d+$/.test(value)) this.retryField = Number(value)
    }
    // Unknown fields are ignored per spec.
  }

  private dispatchIfPending(out: SseMessage[]): void {
    if (this.dataLines.length === 0) {
      // Spec: the event buffer resets on dispatch; the id buffer persists.
      this.eventField = undefined
      return
    }
    const message: SseMessage = { data: this.dataLines.join('\n') }
    if (this.eventField !== undefined) message.event = this.eventField
    if (this.idField !== undefined) message.id = this.idField
    if (this.retryField !== undefined) message.retry = this.retryField
    out.push(message)
    this.dataLines = []
    this.eventField = undefined
  }
}

interface LineBreak {
  index: number
  length: number
}

/**
 * Finds the next line terminator. A lone `\r` at the very end of the buffer is
 * not a terminator yet — it may be the first half of a `\r\n` split across
 * chunks, so we wait for more input.
 */
function findLineBreak(buffer: string): LineBreak | null {
  for (let i = 0; i < buffer.length; i++) {
    const code = buffer.charCodeAt(i)
    if (code === 10) return { index: i, length: 1 }
    if (code === 13) {
      if (i === buffer.length - 1) return null
      return { index: i, length: buffer.charCodeAt(i + 1) === 10 ? 2 : 1 }
    }
  }
  return null
}

/**
 * Streaming UTF-8 decoder for byte chunks. Multi-byte sequences that straddle
 * chunk boundaries are handled by `TextDecoder` in streaming mode.
 */
export class Utf8ChunkDecoder {
  private readonly decoder = new TextDecoder('utf-8')

  push(bytes: Uint8Array): string {
    return this.decoder.decode(bytes, { stream: true })
  }

  flush(): string {
    return this.decoder.decode()
  }
}

function isAsyncIterable(value: unknown): value is AsyncIterable<string | Uint8Array> {
  return typeof value === 'object' && value !== null && Symbol.asyncIterator in value
}

/** Converts a byte/string chunk source into decoded text chunks. */
export async function* decodeUtf8Chunks(
  source: AsyncIterable<string | Uint8Array>
): AsyncGenerator<string> {
  if (!isAsyncIterable(source)) {
    throw new TypeError('decodeUtf8Chunks expects an AsyncIterable of strings or Uint8Arrays')
  }
  const decoder = new Utf8ChunkDecoder()
  for await (const chunk of source) {
    if (typeof chunk === 'string') {
      yield chunk
      continue
    }
    const text = decoder.push(chunk)
    if (text !== '') yield text
  }
  const tail = decoder.flush()
  if (tail !== '') yield tail
}

/** Parses a raw SSE chunk source into complete `SseMessage` objects. */
export async function* sseMessages(
  source: AsyncIterable<string | Uint8Array>
): AsyncGenerator<SseMessage> {
  const parser = new SseParser()
  for await (const text of decodeUtf8Chunks(source)) {
    for (const message of parser.push(text)) yield message
  }
  for (const message of parser.end()) yield message
}

/** Extracts only the `data` payloads of an SSE source as strings. */
export async function* sseData(source: AsyncIterable<string | Uint8Array>): AsyncGenerator<string> {
  for await (const message of sseMessages(source)) yield message.data
}
