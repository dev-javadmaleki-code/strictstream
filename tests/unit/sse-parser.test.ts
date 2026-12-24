import { describe, expect, it } from 'vitest'
import {
  SseParser,
  Utf8ChunkDecoder,
  decodeUtf8Chunks,
  sseData,
  sseMessages,
} from '../../src/core/sse-parser.js'
import { asyncOf } from '../fixtures/synthetic.js'

describe('SseParser', () => {
  it('parses a basic message', () => {
    const parser = new SseParser()
    const out = parser.push('data: hello\n\n')
    expect(out).toEqual([{ data: 'hello' }])
  })

  it('extracts event, id, and retry fields', () => {
    const parser = new SseParser()
    const out = parser.push('event: tick\nid: 7\nretry: 250\ndata: 1\n\n')
    expect(out).toEqual([{ event: 'tick', data: '1', id: '7', retry: 250 }])
  })

  it('joins multiple data lines with newlines', () => {
    const parser = new SseParser()
    const out = parser.push('data: a\ndata: b\ndata:\n\n')
    expect(out).toEqual([{ data: 'a\nb\n' }])
  })

  it('ignores comment lines and unknown fields', () => {
    const parser = new SseParser()
    const out = parser.push(': keep-alive\nfoo: bar\ndata: x\n\n')
    expect(out).toEqual([{ data: 'x' }])
  })

  it('strips exactly one leading space from field values', () => {
    const parser = new SseParser()
    const out = parser.push('data:   two\n\n')
    expect(out).toEqual([{ data: '  two' }])
  })

  it('treats a field with no colon as value-less', () => {
    const parser = new SseParser()
    const out = parser.push('data\n\n')
    expect(out).toEqual([{ data: '' }])
  })

  it('ignores ids containing a NUL character', () => {
    const parser = new SseParser()
    const out = parser.push('id: a\u0000b\ndata: 1\n\n')
    expect(out).toEqual([{ data: '1' }])
  })

  it('ignores non-numeric retry values', () => {
    const parser = new SseParser()
    const out = parser.push('retry: soon\ndata: 1\n\n')
    expect(out).toEqual([{ data: '1' }])
  })

  it('does not dispatch a message without data', () => {
    const parser = new SseParser()
    const out = parser.push('event: tick\nid: 9\n\n')
    expect(out).toEqual([])
  })

  it('keeps the last id across messages but resets the event field', () => {
    const parser = new SseParser()
    const first = parser.push('id: 1\nevent: a\ndata: one\n\n')
    const second = parser.push('data: two\n\n')
    expect(first).toEqual([{ event: 'a', data: 'one', id: '1' }])
    expect(second).toEqual([{ data: 'two', id: '1' }])
  })

  it('handles CRLF terminators', () => {
    const parser = new SseParser()
    const out = parser.push('data: x\r\n\r\n')
    expect(out).toEqual([{ data: 'x' }])
  })

  it('handles bare CR terminators', () => {
    const parser = new SseParser()
    const out = parser.push('data: x\r\r')
    expect(out).toEqual([{ data: 'x' }])
  })

  it('treats CRLF split across chunks as one terminator', () => {
    const parser = new SseParser()
    expect(parser.push('data: x\r')).toEqual([])
    const out = parser.push('\n\n')
    expect(out).toEqual([{ data: 'x' }])
  })

  it('keeps a trailing CR pending until more input or end', () => {
    const parser = new SseParser()
    expect(parser.push('data: x\r')).toEqual([])
    const out = parser.end()
    expect(out).toEqual([{ data: 'x' }])
  })

  it('handles line breaks in the middle of chunks', () => {
    const parser = new SseParser()
    expect(parser.push('da')).toEqual([])
    expect(parser.push('ta: he')).toEqual([])
    const out = parser.push('llo\n\n')
    expect(out).toEqual([{ data: 'hello' }])
  })

  it('strips a leading BOM on the first line', () => {
    const parser = new SseParser()
    const out = parser.push('\ufeffdata: x\n\n')
    expect(out).toEqual([{ data: 'x' }])
  })

  it('flushes a final line without a terminator at end()', () => {
    const parser = new SseParser()
    expect(parser.push('data: x')).toEqual([])
    const out = parser.end()
    expect(out).toEqual([{ data: 'x' }])
  })
})

describe('Utf8ChunkDecoder', () => {
  it('reassembles multi-byte characters split across chunks', () => {
    // 'a' + U+1F600 (4 bytes) + 'b'
    const bytes = new TextEncoder().encode('a\ud83d\ude00b')
    const decoder = new Utf8ChunkDecoder()
    const first = decoder.push(bytes.slice(0, 3))
    const second = decoder.push(bytes.slice(3))
    const tail = decoder.flush()
    expect(first + second + tail).toBe('a\ud83d\ude00b')
  })

  it('decodeUtf8Chunks passes strings through unchanged', async () => {
    const chunks: string[] = []
    for await (const text of decodeUtf8Chunks(asyncOf(['a', 'b']))) chunks.push(text)
    expect(chunks).toEqual(['a', 'b'])
  })

  it('decodeUtf8Chunks reassembles split UTF-8 byte chunks', async () => {
    const encoder = new TextEncoder()
    const bytes = encoder.encode('x\ud83d\ude00y')
    const chunks: string[] = []
    for await (const text of decodeUtf8Chunks(asyncOf([bytes.slice(0, 2), bytes.slice(2)]))) {
      chunks.push(text)
    }
    expect(chunks.join('')).toBe('x\ud83d\ude00y')
  })
})

describe('sseMessages / sseData', () => {
  it('parses a full SSE source into messages', async () => {
    const raw = ['event: a\n', 'data: {"x":1}\n', '\n', 'data: [DONE]\n', '\n']
    const messages = []
    for await (const message of sseMessages(asyncOf(raw))) messages.push(message)
    expect(messages).toEqual([{ event: 'a', data: '{"x":1}' }, { data: '[DONE]' }])
  })

  it('parses byte chunks including split UTF-8', async () => {
    const encoder = new TextEncoder()
    const payload = 'data: héllo\n\n'
    const bytes = encoder.encode(payload)
    const messages = []
    for await (const message of sseMessages(asyncOf([bytes.slice(0, 7), bytes.slice(7)]))) {
      messages.push(message)
    }
    expect(messages).toEqual([{ data: 'héllo' }])
  })

  it('sseData yields only the data payloads', async () => {
    const payloads: string[] = []
    for await (const data of sseData(asyncOf(['event: a\ndata: 1\n\n', 'data: 2\n\n']))) {
      payloads.push(data)
    }
    expect(payloads).toEqual(['1', '2'])
  })
})
