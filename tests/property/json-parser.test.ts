import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { IncrementalJsonParser, parseJsonIncrementally } from '../../src/core/json-parser.js'
import { defaultRepairPipeline } from '../../src/repair/index.js'
import { createStrictStream, openaiAdapter, type StrictStreamEvent } from '../../src/index.js'
import { chunkString } from '../fixtures/synthetic.js'

const jsonNumber = fc
  .double({ noNaN: true })
  .filter((n) => Number.isFinite(n) && Math.abs(n) < 1e300)

function jsonValue(depth: number): fc.Arbitrary<unknown> {
  const leaf = fc.oneof(fc.constant(null), fc.boolean(), jsonNumber, fc.string({ maxLength: 12 }))
  if (depth === 0) return leaf
  return fc.oneof(
    leaf,
    fc.array(jsonValue(depth - 1), { maxLength: 4 }),
    fc.dictionary(fc.string({ maxLength: 8 }), jsonValue(depth - 1), { maxKeys: 4 })
  )
}

/** Structural containment: every value in `a` is present (as a prefix) in `b`. */
function isSubset(a: unknown, b: unknown): boolean {
  if (a === null) return b === null
  if (typeof a === 'boolean' || typeof a === 'number') return a === b
  if (typeof a === 'string') return typeof b === 'string' && b.startsWith(a)
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length <= b.length && a.every((item, i) => isSubset(item, b[i]))
  }
  if (typeof a === 'object') {
    if (typeof b !== 'object' || b === null || Array.isArray(b)) return false
    const aRecord = a as Record<string, unknown>
    const bRecord = b as Record<string, unknown>
    return Object.keys(a).every((key) => key in bRecord && isSubset(aRecord[key], bRecord[key]))
  }
  return false
}

describe('property: incremental parsing equals full-buffer parsing', () => {
  it('produces the same value regardless of chunking', () => {
    fc.assert(
      fc.property(
        fc.record({
          value: jsonValue(3),
          sizes: fc.array(fc.integer({ min: 1, max: 16 }), { minLength: 1, maxLength: 8 }),
        }),
        ({ value, sizes }) => {
          const text = JSON.stringify(value)
          const parser = new IncrementalJsonParser()
          for (const chunk of chunkString(text, sizes)) {
            const result = parser.feed(chunk)
            if (result.status === 'invalid') return false
          }
          const final = parser.end()
          expect(final.status).toBe('complete')
          return JSON.stringify(final.partial) === JSON.stringify(JSON.parse(text))
        }
      ),
      { numRuns: 300 }
    )
  })

  it('never reports a prefix of valid JSON as invalid', () => {
    fc.assert(
      fc.property(
        fc.record({
          value: jsonValue(3),
          cut: fc.nat(),
        }),
        ({ value, cut }) => {
          const text = JSON.stringify(value)
          if (text.length === 0) return true
          const k = cut % text.length
          const parser = new IncrementalJsonParser()
          const result = parser.feed(text.slice(0, k))
          return result.status === 'incomplete'
        }
      ),
      { numRuns: 300 }
    )
  })

  it('partial snapshots are always subsets of the final value and grow monotonically', () => {
    fc.assert(
      fc.property(jsonValue(3), (value) => {
        const text = JSON.stringify(value)
        const parser = new IncrementalJsonParser()
        const partials: unknown[] = []
        let lastRevision = 0
        for (const ch of text) {
          parser.feed(ch)
          if (parser.revision > lastRevision) {
            lastRevision = parser.revision
            const partial = parser.partial
            if (partial !== undefined) partials.push(partial)
          }
        }
        const final = parser.end()
        if (final.status !== 'complete') return false
        const finalValue = JSON.parse(text)
        return (
          partials.every((p) => isSubset(p, finalValue)) &&
          partials.every((p, i) => i === 0 || isSubset(partials[i - 1]!, p))
        )
      }),
      { numRuns: 200 }
    )
  })
})

describe('property: repair truncations into valid prefixes', () => {
  /** Number-continuation characters — a cut between two of them is mid-number. */
  const NUMBERISH = /[0-9.eE+-]/

  it('repairs safe truncation points into subsets of the original value', () => {
    fc.assert(
      fc.property(
        fc.record({
          value: jsonValue(3),
          cut: fc.nat(),
        }),
        ({ value, cut }) => {
          const text = JSON.stringify(value)
          if (text.length < 2) return true
          const k = (cut % (text.length - 1)) + 1
          // Mid-number truncations are deliberately excluded: repairing
          // "[-5" from "[-5e-324]" yields [-5] — a truncated number, not a
          // prefix-subset. See docs/DECISIONS.md (ADR 7).
          if (NUMBERISH.test(text.charAt(k - 1)) && NUMBERISH.test(text.charAt(k))) {
            return true
          }
          const prefix = text.slice(0, k)
          const parser = new IncrementalJsonParser()
          parser.feed(prefix)
          const status = parser.end().status
          if (status !== 'incomplete') return true // complete prefixes need no repair
          const attempt = defaultRepairPipeline.apply(prefix)
          if (attempt === null) return true // not repairable — allowed, not required
          const reparsed = parseJsonIncrementally(attempt.text)
          if (reparsed.status !== 'complete') return false
          return isSubset(reparsed.partial, value)
        }
      ),
      { numRuns: 400 }
    )
  })
})

describe('property: repair of mid-number truncation (documented behavior)', () => {
  it('repairs a truncated number into the truncated value', () => {
    const attempt = defaultRepairPipeline.apply('[-5')
    expect(attempt).not.toBeNull()
    expect(JSON.parse(attempt!.text)).toEqual([-5])
  })
})

describe('property: tool-call argument streaming end to end', () => {
  it('reconstructs the original object from random OpenAI argument fragments', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          value: fc
            .dictionary(fc.string({ minLength: 1, maxLength: 8 }), jsonValue(2), { maxKeys: 4 })
            .filter((dict) => Object.keys(dict).length >= 1),
          sizes: fc.array(fc.integer({ min: 1, max: 12 }), { minLength: 1, maxLength: 6 }),
        }),
        async ({ value, sizes }) => {
          const args = JSON.stringify(value)
          const chunks = chunkString(args, sizes).map(
            (fragment) =>
              ({
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'c1',
                          type: 'function',
                          function: { name: 'f', arguments: fragment },
                        },
                      ],
                    },
                  },
                ],
              }) as unknown
          )
          const stream = createStrictStream({
            adapter: openaiAdapter(
              (async function* () {
                for (const chunk of chunks) yield chunk
              })()
            ),
            select: { toolCall: 0 },
          })
          let final: StrictStreamEvent<unknown> | undefined
          for await (const event of stream) {
            if (event.type === 'final' || event.type === 'repaired-final') final = event
          }
          return (
            final !== undefined &&
            final.type === 'final' &&
            JSON.stringify(final.value) === JSON.stringify(value)
          )
        }
      ),
      { numRuns: 150 }
    )
  })
})
