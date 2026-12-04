/**
 * Token bucket rate limiter.
 *
 * Allows bursts up to `capacity` while enforcing a sustained rate of
 * `refillRate` tokens per second. Waiters are served strictly FIFO.
 */
export class TokenBucket {
  /**
   * @param {number} capacity - Maximum burst size (>= 1)
   * @param {number} refillRate - Tokens added per second (> 0)
   * @param {object} [clock] - Injectable clock for tests
   * @param {() => number} [clock.now]
   */
  constructor(capacity = 1, refillRate = 1, clock = {}) {
    if (!(capacity >= 1)) throw new RangeError('capacity must be >= 1');
    if (!(refillRate > 0)) throw new RangeError('refillRate must be > 0');
    this.capacity = capacity;
    this.refillRate = refillRate;
    this.now = clock.now || (() => Date.now());
    this.tokens = capacity;
    this.lastRefill = this.now();
    this.queue = [];
    this.timer = null;
  }

  refill() {
    const now = this.now();
    const elapsedSeconds = Math.max(0, now - this.lastRefill) / 1000;
    this.tokens = Math.min(this.capacity, this.tokens + elapsedSeconds * this.refillRate);
    this.lastRefill = now;
  }

  /**
   * Wait until a token is available, then consume it.
   * @returns {Promise<void>}
   */
  acquire() {
    this.refill();
    if (this.queue.length === 0 && this.tokens >= 1) {
      this.tokens -= 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push(resolve);
      this.schedule();
    });
  }

  schedule() {
    if (this.timer || this.queue.length === 0) return;
    const deficit = Math.max(0, 1 - this.tokens);
    const waitMs = Math.ceil((deficit / this.refillRate) * 1000);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.drain();
    }, waitMs);
    // Never keep the process alive just for queued rate-limit timers.
    this.timer.unref?.();
  }

  drain() {
    this.refill();
    while (this.queue.length > 0 && this.tokens >= 1) {
      this.tokens -= 1;
      this.queue.shift()();
    }
    this.schedule();
  }

  getState() {
    this.refill();
    return {
      tokens: this.tokens,
      capacity: this.capacity,
      refillRate: this.refillRate,
      queueLength: this.queue.length,
    };
  }
}
