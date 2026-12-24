import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { resolveValidator } from '../../src/core/validation.js'
import { UnsupportedSchemaError } from '../../src/core/errors.js'

describe('resolveValidator', () => {
  it('returns null for undefined (no schema)', () => {
    expect(resolveValidator(undefined)).toBeNull()
  })

  it('detects Zod schemas', () => {
    const validator = resolveValidator(z.object({ a: z.string() }))
    expect(validator).not.toBeNull()
    expect(validator?.supportsPartial).toBe(true)
  })

  it('detects Standard Schema v1 schemas', () => {
    const schema = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: (value: unknown) =>
          value === 42 ? { value } : { issues: [{ message: 'not 42', path: ['root'] }] },
      },
    }
    const validator = resolveValidator(schema)
    expect(validator).not.toBeNull()
    expect(validator?.supportsPartial).toBe(false)
  })

  it('rejects unsupported schemas', () => {
    expect(() => resolveValidator(42)).toThrow(UnsupportedSchemaError)
    expect(() => resolveValidator({})).toThrow(UnsupportedSchemaError)
  })
})

describe('Zod partial validation', () => {
  const schema = z.object({
    name: z.string(),
    age: z.number(),
  })

  it('accepts a partial with missing keys', () => {
    const validator = resolveValidator(schema)!
    const result = validator.validatePartial({ name: 'Ali' })
    expect(result).toEqual({ valid: true, issues: [] })
  })

  it('flags a present value with the wrong type', () => {
    const validator = resolveValidator(schema)!
    const result = validator.validatePartial({ age: 'x' })
    expect(result?.valid).toBe(false)
    expect(result?.issues).toEqual([{ path: ['age'], message: expect.stringContaining('number') }])
  })

  it('validates nested objects deeply', () => {
    const nested = z.object({
      user: z.object({ name: z.string(), email: z.string() }),
    })
    const validator = resolveValidator(nested)!
    expect(validator.validatePartial({ user: { name: 'x' } })?.valid).toBe(true)
    const bad = validator.validatePartial({ user: { email: 5 } })
    expect(bad?.valid).toBe(false)
    expect(bad?.issues[0]?.path).toEqual(['user', 'email'])
  })

  it('validates array elements element-wise and ignores length constraints', () => {
    const arr = z.object({ list: z.array(z.number()).min(3) })
    const validator = resolveValidator(arr)!
    // [1, 2] is a valid *partial* of a min(3) array that is still streaming.
    expect(validator.validatePartial({ list: [1, 2] })?.valid).toBe(true)
    const bad = validator.validatePartial({ list: [1, 'x'] })
    expect(bad?.valid).toBe(false)
    expect(bad?.issues[0]?.path).toEqual(['list', 1])
  })

  it('walks shapes inside arrays of objects', () => {
    const schema = z.object({ items: z.array(z.object({ id: z.string() })) })
    const validator = resolveValidator(schema)!
    expect(validator.validatePartial({ items: [{ id: 'a' }] })?.valid).toBe(true)
    const bad = validator.validatePartial({ items: [{ id: 1 }, { id: 'ok' }] })
    expect(bad?.valid).toBe(false)
    expect(bad?.issues[0]?.path).toEqual(['items', 0, 'id'])
  })

  it('unwraps optional and nullable schemas', () => {
    const schema = z.object({
      opt: z.object({ a: z.number() }).optional(),
      nullable: z.object({ b: z.string() }).nullable(),
    })
    const validator = resolveValidator(schema)!
    expect(validator.validatePartial({ opt: { a: 1 } })?.valid).toBe(true)
    expect(validator.validatePartial({ opt: { a: 'x' } })?.valid).toBe(false)
    expect(validator.validatePartial({ nullable: { b: 'ok' } })?.valid).toBe(true)
    expect(validator.validatePartial({ nullable: { b: 3 } })?.valid).toBe(false)
  })

  it('does not flag unknown keys during partial validation', () => {
    const validator = resolveValidator(schema)!
    expect(validator.validatePartial({ unknownKey: 1 })?.valid).toBe(true)
  })

  it('checks non-object partials against the root schema', () => {
    const validator = resolveValidator(schema)!
    expect(validator.validatePartial('not an object')?.valid).toBe(false)
  })
})

describe('Zod final validation', () => {
  it('returns the typed value on success', () => {
    const validator = resolveValidator(z.object({ a: z.number() }))!
    const result = validator.validateFinal({ a: 1 })
    expect(result.ok).toBe(true)
    expect(result.value).toEqual({ a: 1 })
    expect(result.issues).toEqual([])
  })

  it('maps issues with paths on failure', () => {
    const validator = resolveValidator(z.object({ a: z.object({ b: z.string() }) }))!
    const result = validator.validateFinal({ a: { b: 1 } })
    expect(result.ok).toBe(false)
    expect(result.issues[0]?.path).toEqual(['a', 'b'])
    expect(result.issues[0]?.message).toBeTruthy()
  })
})

describe('Standard Schema final validation', () => {
  const schema = {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (value: unknown) => {
        if (typeof value === 'object' && value !== null && 'ok' in value) {
          return { value }
        }
        return { issues: [{ message: 'missing ok', path: ['ok'] }] }
      },
    },
  }

  it('validates finals through the standard interface', () => {
    const validator = resolveValidator(schema)!
    expect(validator.validateFinal({ ok: true }).ok).toBe(true)
    const bad = validator.validateFinal({ nope: 1 })
    expect(bad.ok).toBe(false)
    expect(bad.issues).toEqual([{ path: ['ok'], message: 'missing ok' }])
  })

  it('returns null for partials', () => {
    const validator = resolveValidator(schema)!
    expect(validator.validatePartial({ ok: true })).toBeNull()
  })

  it('rejects async validators deterministically', () => {
    const asyncSchema = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: async (value: unknown) => ({ value }),
      },
    }
    const validator = resolveValidator(asyncSchema)!
    expect(() => validator.validateFinal({})).toThrow(UnsupportedSchemaError)
  })
})
