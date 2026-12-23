import { BackpressureError } from './errors.js'

interface ItemWaiter<T> {
  resolve: (result: IteratorResult<T, undefined>) => void
  reject: (error: unknown) => void
}

/**
 * A bounded FIFO queue mediating between an eager producer and a consumer.
 *
 * - `block` overflow policy: the producer awaits free capacity. This is
 *   consumer backpressure — the pipeline never buffers more than `capacity`
 *   deltas in memory.
 * - `fail` overflow policy: throws {@link BackpressureError} as soon as the
 *   queue is full.
 *
 * A `drop` policy is intentionally not implemented: dropping fragments of a
 * structured stream silently corrupts the parsed output.
 */
export class StreamBuffer<T> {
  private items: T[] = []
  private closed = false
  private failure: unknown = null
  private spaceWaiters: Array<(reason: 'space' | 'closed') => void> = []
  private itemWaiters: ItemWaiter<T>[] = []
  readonly capacity: number
  readonly overflow: 'block' | 'fail'

  constructor(capacity: number, overflow: 'block' | 'fail') {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new TypeError(`capacity must be a positive integer, received ${capacity}`)
    }
    this.capacity = capacity
    this.overflow = overflow
  }

  /** Number of currently buffered items. */
  get size(): number {
    return this.items.length
  }

  get isClosed(): boolean {
    return this.closed
  }

  /**
   * Enqueues one item. When the queue is full:
   * - `fail` → rejects immediately.
   * - `block` → resolves once the consumer frees a slot, or when the buffer
   *   is closed (in which case the item is dropped silently).
   */
  async push(item: T): Promise<void> {
    if (this.closed) return
    while (this.items.length >= this.capacity && !this.closed) {
      if (this.overflow === 'fail') {
        throw new BackpressureError(
          `buffer capacity of ${this.capacity} exceeded (overflow: 'fail')`,
          { capacity: this.capacity }
        )
      }
      await this.waitForSpace()
      if (this.closed) return
    }
    this.items.push(item)
    this.notifyItem()
  }

  /** Dequeues one item, or resolves `{ done: true }` when closed and drained. */
  next(): Promise<IteratorResult<T, undefined>> {
    if (this.items.length > 0) {
      const value = this.items.shift()!
      this.notifySpace()
      return Promise.resolve({ done: false, value })
    }
    if (this.failure !== null) {
      return Promise.reject(this.failure)
    }
    if (this.closed) {
      return Promise.resolve({ done: true, value: undefined })
    }
    return new Promise<IteratorResult<T, undefined>>((resolve, reject) => {
      this.itemWaiters.push({ resolve, reject })
    })
  }

  /** Closes the queue for producers; buffered items remain consumable. */
  close(): void {
    if (this.closed) return
    this.closed = true
    const spaceWaiters = [...this.spaceWaiters]
    this.spaceWaiters = []
    for (const waiter of spaceWaiters) waiter('closed')
    if (this.items.length === 0) {
      const pending = [...this.itemWaiters]
      this.itemWaiters = []
      for (const waiter of pending) waiter.resolve({ done: true, value: undefined })
    }
  }

  /**
   * Closes the queue with an error: pending and future `next()` calls reject
   * with it, and buffered items are discarded.
   */
  fail(error: unknown): void {
    this.failure = error
    this.items = []
    const pending = [...this.itemWaiters]
    this.itemWaiters = []
    for (const waiter of pending) waiter.reject(error)
    this.close()
  }
  /**
   * Eagerly drains `source` into this buffer (bounded by capacity) until the
   * source ends or the buffer is closed. Source errors are surfaced to the
   * consumer through `next()`.
   */
  async pump(source: AsyncIterable<T>): Promise<void> {
    try {
      for await (const item of source) {
        if (this.closed) break
        await this.push(item)
        if (this.closed) break
      }
    } catch (error) {
      this.fail(error)
      return
    }
    this.close()
  }

  private waitForSpace(): Promise<'space' | 'closed'> {
    return new Promise((resolve) => {
      this.spaceWaiters.push(resolve)
    })
  }

  private notifyItem(): void {
    const waiter = this.itemWaiters.shift()
    if (waiter === undefined) return
    const value = this.items.shift()
    if (value === undefined) {
      waiter.resolve({ done: true, value: undefined })
    } else {
      waiter.resolve({ done: false, value })
    }
  }

  /** Wakes one blocked producer after a slot was freed. */
  private notifySpace(): void {
    const waiter = this.spaceWaiters.shift()
    if (waiter !== undefined) waiter('space')
  }
}
