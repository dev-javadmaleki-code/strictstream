import { describe, expect, it } from 'vitest'
import {
  closeOpenContainers,
  closeUnterminatedStrings,
  defaultRepairPipeline,
  removeTrailingComma,
  repairPipeline,
} from '../../src/repair/index.js'

describe('closeUnterminatedStrings', () => {
  it('closes an unterminated string', () => {
    const fixer = closeUnterminatedStrings
    expect(fixer.apply('{"a":"abc')).toEqual({
      text: '{"a":"abc"',
      action: expect.any(String),
    })
  })

  it('closes a string that ends mid-escape by dropping the backslash', () => {
    const result = closeUnterminatedStrings.apply('{"a":"ab\\')
    expect(result?.text).toBe('{"a":"ab"')
  })

  it('does nothing when quotes are balanced', () => {
    expect(closeUnterminatedStrings.apply('{"a":"b"}')).toBeNull()
    expect(closeUnterminatedStrings.apply('[1]')).toBeNull()
  })

  it('does not confuse escaped quotes with open strings', () => {
    expect(closeUnterminatedStrings.apply('{"a":"b\\"c"}')).toBeNull()
  })
})

describe('removeTrailingComma', () => {
  it('removes a trailing comma and whitespace', () => {
    expect(removeTrailingComma.apply('{"a":1,')).toEqual({
      text: '{"a":1',
      action: expect.any(String),
    })
    expect(removeTrailingComma.apply('{"a":1,  \n')).toEqual({
      text: '{"a":1',
      action: expect.any(String),
    })
  })

  it('does nothing without a trailing comma', () => {
    expect(removeTrailingComma.apply('{"a":1}')).toBeNull()
    expect(removeTrailingComma.apply('[1]')).toBeNull()
  })
})

describe('closeOpenContainers', () => {
  it('appends the matching closing delimiters', () => {
    expect(closeOpenContainers.apply('{"a":[1')).toEqual({
      text: '{"a":[1]}',
      action: expect.any(String),
    })
  })

  it('closes multiple nested containers in reverse order', () => {
    expect(closeOpenContainers.apply('{"a":[{')).toEqual({
      text: '{"a":[{}]}',
      action: expect.any(String),
    })
  })

  it('does nothing when the buffer ends inside a string', () => {
    expect(closeOpenContainers.apply('{"a":"unclosed')).toBeNull()
  })

  it('does nothing when containers are balanced', () => {
    expect(closeOpenContainers.apply('{"a":[1]}')).toBeNull()
  })
})

describe('repairPipeline', () => {
  const pipeline = repairPipeline([
    closeUnterminatedStrings,
    removeTrailingComma,
    closeOpenContainers,
  ])

  it('requires at least one fixer', () => {
    expect(() => repairPipeline([])).toThrow(TypeError)
  })

  it('repairs an open object', () => {
    const result = pipeline.apply('{"a":1')
    expect(result).not.toBeNull()
    expect(JSON.parse(result!.text)).toEqual({ a: 1 })
    expect(result!.repairs.map((r) => r.fixer)).toEqual(['close-open-containers'])
  })

  it('repairs an unterminated string inside an open object', () => {
    const result = pipeline.apply('{"a":"ab')
    expect(JSON.parse(result!.text)).toEqual({ a: 'ab' })
  })

  it('repairs a trailing comma inside an open array', () => {
    const result = pipeline.apply('{"a":[1,2,')
    expect(JSON.parse(result!.text)).toEqual({ a: [1, 2] })
    expect(result!.repairs.length).toBe(2)
  })

  it('reports failure when the result is still not a complete value', () => {
    expect(pipeline.apply('{"a":')).toBeNull()
    expect(pipeline.apply('x')).toBeNull()
    expect(pipeline.apply('')).toBeNull()
    expect(pipeline.apply('tru')).toBeNull()
  })

  it('returns a no-op success for already-complete input', () => {
    const result = pipeline.apply('{"a":1}')
    expect(result).toEqual({ text: '{"a":1}', repairs: [] })
  })

  it('the default pipeline behaves like the composed one', () => {
    const result = defaultRepairPipeline.apply('{"a":[1,')
    expect(JSON.parse(result!.text)).toEqual({ a: [1] })
  })
})
