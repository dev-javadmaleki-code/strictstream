import { describe, expect, it } from 'vitest'
import { IncrementalJsonParser } from '../../src/core/json-parser.js'

function parseAll(text: string, sizes: readonly number[] = [1]) {
  const parser = new IncrementalJsonParser()
  let last = parser.feed('')
  let i = 0
  let j = 0
  while (i < text.length) {
    const size = sizes[j % sizes.length] ?? 1
    last = parser.feed(text.slice(i, i + size))
    if (last.status === 'invalid') return last
    i += size
    j++
  }
  return parser.end()
}

describe('IncrementalJsonParser — complete values', () => {
  const cases: Array<[string, unknown]> = [
    ['true', true],
    ['false', false],
    ['null', null],
    ['0', 0],
    ['-1', -1],
    ['3.14', 3.14],
    ['1e10', 1e10],
    ['-2.5E-3', -2.5e-3],
    ['1.5e+3', 1500],
    ['"hello"', 'hello'],
    ['""', ''],
    ['[]', []],
    ['{}', {}],
    ['[1,[2,[3]]]', [1, [2, [3]]]],
    ['{"a":1,"b":{"c":[true,null,"x"]}}', { a: 1, b: { c: [true, null, 'x'] } }],
  ]

  it.each(cases)('parses %s', (text, expected) => {
    expect(parseAll(text)).toMatchObject({ status: 'complete', partial: expected })
  })

  it('parses escapes', () => {
    expect(parseAll('"\\" \\\\ \\/ \\b \\f \\n \\r \\t"')).toMatchObject({
      status: 'complete',
      partial: '" \\ / \b \f \n \r \t',
    })
  })

  it('parses unicode escapes and surrogate pairs', () => {
    expect(parseAll('"\\u0041\\u00e9"')).toMatchObject({ status: 'complete', partial: 'Aé' })
    expect(parseAll('"\\ud83d\\ude00"')).toMatchObject({ status: 'complete', partial: '😀' })
  })

  it('keeps lone surrogate halves, matching JSON.parse', () => {
    expect(parseAll('"\\ud800"').partial).toBe(JSON.parse('"\\ud800"'))
  })

  it('accepts raw unicode characters including astral plane', () => {
    expect(parseAll('"héllo 😀"')).toMatchObject({ status: 'complete', partial: 'héllo 😀' })
  })

  it('accepts leading and trailing whitespace', () => {
    expect(parseAll('  \n\t{"a":1} \r\n')).toMatchObject({ status: 'complete', partial: { a: 1 } })
  })

  it('parses with large chunk sizes', () => {
    expect(parseAll('{"a":[1,2,3],"b":"x"}', [1000])).toMatchObject({
      status: 'complete',
      partial: { a: [1, 2, 3], b: 'x' },
    })
  })

  it('parses across irregular chunk boundaries', () => {
    const text = JSON.stringify({ name: 'Ali', tags: ['a', 'b'], score: 3.5 })
    for (const sizes of [[1], [1, 3, 2], [2, 1, 5], [7]]) {
      const result = parseAll(text, sizes)
      expect(result.status).toBe('complete')
      expect(result.partial).toEqual(JSON.parse(text))
    }
  })
})

describe('IncrementalJsonParser — invalid input', () => {
  const invalid: string[] = [
    '{,}',
    '[1,]',
    '{"a"}',
    '{"a" 1}',
    '{"a":1 "b":2}',
    '01',
    '--1',
    '{}x',
    '"a"x',
    'trux',
    'nulq',
    '"\\q"',
    '"\\u12g4"',
    '"a\nb"',
    ']',
    '{]',
    '[}',
    '[,1]',
    '{"a":}',
    '{"a":,}',
    '{}}',
    '[1]]',
    'truefalse',
  ]

  it.each(invalid)('rejects %s', (text) => {
    const result = parseAll(text)
    expect(result.status).toBe('invalid')
    expect(result.error).toBeDefined()
    expect(result.errorOffset).toBeGreaterThanOrEqual(0)
  })

  it('reports the offset of the offending character', () => {
    const parser = new IncrementalJsonParser()
    const result = parser.feed('{"a" 1}')
    expect(result.status).toBe('invalid')
    expect(result.errorOffset).toBe(5)
  })

  it('rejects an empty stream at end()', () => {
    const parser = new IncrementalJsonParser()
    expect(parser.end()).toMatchObject({
      status: 'invalid',
      error: expect.stringContaining('empty'),
    })
  })

  it('rejects non-string chunks defensively', () => {
    const parser = new IncrementalJsonParser()
    // @ts-expect-error runtime contract check
    const result = parser.feed(42)
    expect(result.status).toBe('invalid')
  })

  it('rejects characters after a completed value', () => {
    const parser = new IncrementalJsonParser()
    expect(parser.feed('{"a":1}').status).toBe('incomplete')
    expect(parser.feed('  ').status).toBe('incomplete')
    const result = parser.feed('x')
    expect(result.status).toBe('invalid')
  })

  it('stays invalid after the first failure', () => {
    const parser = new IncrementalJsonParser()
    parser.feed('[1,]')
    expect(parser.feed('{}').status).toBe('invalid')
    expect(parser.end().status).toBe('invalid')
  })

  it('enforces the maximum nesting depth', () => {
    const parser = new IncrementalJsonParser({ maxDepth: 2 })
    const result = parser.feed('[[[1]]]')
    expect(result.status).toBe('invalid')
    expect(result.error).toContain('depth')
    const okParser = new IncrementalJsonParser({ maxDepth: 3 })
    expect(okParser.feed('[[[1]]]').status).toBe('incomplete')
    expect(okParser.end().status).toBe('complete')
  })
})

describe('IncrementalJsonParser — incomplete input', () => {
  const incomplete: string[] = [
    '{',
    '{"a"',
    '{"a":',
    '{"a":1',
    '{"a":1,',
    '"abc',
    '[',
    '[1',
    '[1,',
    'tru',
    'fals',
    'nul',
    '-',
    '12.',
    '12e',
    '12e+',
    '{"a":[1,2',
    '{"a":"b\\u00e',
  ]

  it.each(incomplete)('marks %s as incomplete (repairable)', (text) => {
    const parser = new IncrementalJsonParser()
    const result = parser.feed(text)
    expect(result.status).toBe('incomplete')
    const end = parser.end()
    expect(end.status).toBe('incomplete')
  })

  it('completes a buffered number at end()', () => {
    const parser = new IncrementalJsonParser()
    parser.feed('123')
    expect(parser.currentStatus).toBe('incomplete')
    const result = parser.end()
    expect(result.status).toBe('complete')
    expect(result.partial).toBe(123)
  })

  it('marks a lone number fragment like "12." incomplete at end()', () => {
    const parser = new IncrementalJsonParser()
    parser.feed('12.')
    expect(parser.end().status).toBe('incomplete')
  })
})

describe('IncrementalJsonParser — partial value tree', () => {
  it('exposes only fully parsed entries and keeps them stable', () => {
    const parser = new IncrementalJsonParser()
    parser.feed('{"name":"Ali","age":30,"tags":["a","b"]}')
    expect(parser.partial).toEqual({ name: 'Ali', age: 30, tags: ['a', 'b'] })
  })

  it('grows the partial snapshot as fragments arrive', () => {
    const parser = new IncrementalJsonParser()
    parser.feed('{"name":"Al')
    expect(parser.partial).toEqual({}) // root object opened, no completed entries yet
    parser.feed('i"')
    expect(parser.partial).toEqual({ name: 'Ali' })
    parser.feed(',"age":3')
    expect(parser.partial).toEqual({ name: 'Ali' }) // "3" is not terminated yet
    parser.feed('0')
    expect(parser.partial).toEqual({ name: 'Ali' }) // "30" is not terminated yet
    parser.feed('}')
    expect(parser.partial).toEqual({ name: 'Ali', age: 30 })
  })

  it('does not mutate earlier snapshots', () => {
    const parser = new IncrementalJsonParser()
    parser.feed('{"a":1,')
    const first = parser.partial
    parser.feed('"b":2}')
    expect(first).toEqual({ a: 1 })
    expect(parser.partial).toEqual({ a: 1, b: 2 })
  })

  it('exposes completed array elements only', () => {
    const parser = new IncrementalJsonParser()
    parser.feed('[1,2,')
    expect(parser.partial).toEqual([1, 2])
    parser.feed('3')
    expect(parser.partial).toEqual([1, 2]) // "3" is not terminated yet
    parser.feed(']')
    expect(parser.partial).toEqual([1, 2, 3])
  })

  it('counts revisions for completed values and containers', () => {
    const parser = new IncrementalJsonParser()
    expect(parser.revision).toBe(0)
    parser.feed('{"a":1,"b":[2]}')
    // values: 1, 2, [2], plus the outer object = 4
    expect(parser.revision).toBe(4)
  })

  it('exposes nested completed subtrees while parents stay open', () => {
    const parser = new IncrementalJsonParser()
    parser.feed('{"outer":{"x":[1,{"k":"v"')
    expect(parser.partial).toEqual({ outer: { x: [1, { k: 'v' }] } })
    parser.feed('}]}}')
    expect(parser.partial).toEqual({ outer: { x: [1, { k: 'v' }] } })
    expect(parser.end().status).toBe('complete')
  })
})
