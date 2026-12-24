import { describe, expect, it } from 'vitest'
import { StreamBuffer } from '../../src/core/backpressure.js'
import { BackpressureError } from '../../src/core/errors.js'
import { asyncOf } from '../fixtures/synthetic.js'

describe('StreamBuffer', () => {
  it('rejects invalid capacity', () => {
    expect(() => new StreamBuffer(0, 'block')).toThrow(TypeError)
    expect(() => new StreamBuffer(1.5, 'block')).toThrow(TypeError)
    expect(() => new StreamBuffer(-1, 'fail')).toThrow(TypeError)
  })

  it('pushes and drains items in FIFO order', async () => {
    const buffer = new StreamBuffer<number>(3, 'block')
    await buffer.push(1)
    await buffer.push(2)
    expect(buffer.size).toBe(2)
    expect(await buffer.next()).toEqual({ done: false, value: 1 })
    expect(await buffer.next()).toEqual({ done: false, value: 2 })
    expect(buffer.size).toBe(0)
  })

  it('throws BackpressureError when full with overflow: fail', async () => {
    const buffer = new StreamBuffer<number>(1, 'fail')
    await buffer.push(1)
    await expect(buffer.push(2)).rejects.toThrow(BackpressureError)
  })

  it('blocks the producer with overflow: block until the consumer drains', async () => {
    const buffer = new StreamBuffer<number>(1, 'block')
    await buffer.push(1)
    let secondPushResolved = false
    const secondPush = buffer.push(2).then(() => {
      secondPushResolved = true
    })
    await Promise.resolve() // let microtasks settle
    expect(secondPushResolved).toBe(false)
    expect(await buffer.next()).toEqual({ done: false, value: 1 })
    await secondPush
    expect(secondPushResolved).toBe(true)
    expect(await buffer.next()).toEqual({ done: false, value: 2 })
  })

  it('silently drops pushes after close', async () => {
    const buffer = new StreamBuffer<number>(2, 'block')
    await buffer.push(1)
    buffer.close()
    await buffer.push(2)
    expect(buffer.size).toBe(1)
    expect(await buffer.next()).toEqual({ done: false, value: 1 })
    expect(await buffer.next()).toEqual({ done: true, value: undefined })
  })

  it('drains buffered items after close, then reports done', async () => {
    const buffer = new StreamBuffer<number>(4, 'block')
    await buffer.push(1)
    await buffer.push(2)
    buffer.close()
    expect(await buffer.next()).toEqual({ done: false, value: 1 })
    expect(await buffer.next()).toEqual({ done: false, value: 2 })
    expect(await buffer.next()).toEqual({ done: true, value: undefined })
  })

  it('resolves pending consumers with done on close', async () => {
    const buffer = new StreamBuffer<number>(1, 'block')
    const pending = buffer.next()
    buffer.close()
    expect(await pending).toEqual({ done: true, value: undefined })
  })

  it('rejects pending consumers with the failure on fail', async () => {
    const buffer = new StreamBuffer<number>(1, 'block')
    const pending = buffer.next()
    const failure = new Error('source exploded')
    buffer.fail(failure)
    await expect(pending).rejects.toBe(failure)
    await expect(buffer.next()).rejects.toBe(failure)
  })

  it('pumps an entire source eagerly but bounded by capacity', async () => {
    const buffer = new StreamBuffer<number>(2, 'block')
    const pump = buffer.pump(asyncOf([1, 2, 3]))
    // Pump fills 1, 2 and blocks on 3 — the consumer drains everything.
    expect(await buffer.next()).toEqual({ done: false, value: 1 })
    expect(await buffer.next()).toEqual({ done: false, value: 2 })
    expect(await buffer.next()).toEqual({ done: false, value: 3 })
    expect(await buffer.next()).toEqual({ done: true, value: undefined })
    await pump
  })

  it('surfaces source failures through next()', async () => {
    const buffer = new StreamBuffer<number>(2, 'block')
    async function* failing(): AsyncGenerator<number> {
      yield 1
      throw new Error('boom')
    }
    const pump = buffer.pump(failing())
    expect(await buffer.next()).toEqual({ done: false, value: 1 })
    await expect(buffer.next()).rejects.toThrow('boom')
    await expect(buffer.next()).rejects.toThrow('boom')
    await pump
  })

  it('stops pumping once closed', async () => {
    const buffer = new StreamBuffer<number>(2, 'block')
    const consumed: number[] = []
    async function* endless(): AsyncGenerator<number> {
      let i = 0
      while (true) {
        consumed.push(i)
        yield i++
      }
    }
    const pump = buffer.pump(endless())
    expect(await buffer.next()).toEqual({ done: false, value: 0 })
    buffer.close()
    await pump
    // The pump must terminate shortly after close instead of looping forever.
    const snapshot = consumed.length
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(consumed.length - snapshot).toBeLessThanOrEqual(2)
  })
})
