import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TokenBucket } from '../../src/utils/rate-limiter.js';

/** Clock backed by the (faked) Date so it always agrees with fake timers. */
const fakeClock = { now: () => Date.now() };

/** Track settlement of a promise without awaiting it. */
function track(promise) {
  const state = { settled: false };
  promise.then(() => {
    state.settled = true;
  });
  return state;
}

describe('TokenBucket constructor', () => {
  it('uses sane defaults (capacity 1, 1 token/s) starting full', () => {
    const bucket = new TokenBucket();
    const state = bucket.getState();
    expect(state.capacity).toBe(1);
    expect(state.refillRate).toBe(1);
    expect(state.tokens).toBe(1);
    expect(state.queueLength).toBe(0);
  });

  it.each([0, 0.5, -1, NaN, null, 'abc'])('rejects capacity %s', (capacity) => {
    expect(() => new TokenBucket(capacity, 1)).toThrow(RangeError);
  });

  it.each([0, -1, NaN, null, 'abc'])('rejects refillRate %s', (rate) => {
    expect(() => new TokenBucket(1, rate)).toThrow(RangeError);
  });

  it('accepts fractional refill rates and capacities >= 1', () => {
    expect(() => new TokenBucket(1.5, 0.25)).not.toThrow();
  });
});

describe('TokenBucket with an injected manual clock (no queueing)', () => {
  it('refills proportionally to elapsed time and caps at capacity', async () => {
    let t = 10_000;
    const bucket = new TokenBucket(4, 2, { now: () => t });
    for (let i = 0; i < 4; i += 1) await bucket.acquire();
    expect(bucket.getState().tokens).toBe(0);

    t += 250; // 0.25 s * 2 tokens/s = 0.5 tokens
    expect(bucket.getState().tokens).toBeCloseTo(0.5, 10);

    t += 750; // +1.5 tokens -> 2
    expect(bucket.getState().tokens).toBeCloseTo(2, 10);

    t += 60_000; // capped
    expect(bucket.getState().tokens).toBe(4);
  });

  it('ignores a clock that goes backwards (no negative refill)', async () => {
    let t = 5_000;
    const bucket = new TokenBucket(2, 1, { now: () => t });
    await bucket.acquire();
    t -= 3_000;
    expect(bucket.getState().tokens).toBe(1);
  });

  it('getState reports capacity, refillRate and queue length', () => {
    let t = 0;
    const bucket = new TokenBucket(3, 0.5, { now: () => t });
    expect(bucket.getState()).toEqual({ tokens: 3, capacity: 3, refillRate: 0.5, queueLength: 0 });
  });
});

describe('TokenBucket with fake timers', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(1_700_000_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('allows a burst up to capacity immediately', async () => {
    const bucket = new TokenBucket(3, 1, fakeClock);
    const results = [bucket.acquire(), bucket.acquire(), bucket.acquire()].map(track);
    await Promise.resolve();
    await Promise.resolve();
    expect(results.every((r) => r.settled)).toBe(true);
    expect(bucket.getState().tokens).toBe(0);
    expect(bucket.getState().queueLength).toBe(0);
  });

  it('makes the request after the burst wait for a refill', async () => {
    const bucket = new TokenBucket(3, 1, fakeClock);
    await Promise.all([bucket.acquire(), bucket.acquire(), bucket.acquire()]);
    const fourth = track(bucket.acquire());
    expect(bucket.getState().queueLength).toBe(1);

    await vi.advanceTimersByTimeAsync(999);
    expect(fourth.settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(fourth.settled).toBe(true);
    expect(bucket.getState().queueLength).toBe(0);
  });

  it('enforces the sustained rate (rate 2/s -> one waiter every 500 ms)', async () => {
    const bucket = new TokenBucket(1, 2, fakeClock);
    const start = Date.now();
    const times = [];
    const waiters = Array.from({ length: 10 }, () => bucket.acquire().then(() => times.push(Date.now() - start)));

    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all(waiters);

    expect(times).toEqual([0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500]);
  });

  it('never releases more than capacity + rate * elapsed tokens', async () => {
    const bucket = new TokenBucket(5, 1, fakeClock);
    const times = [];
    const start = Date.now();
    for (let i = 0; i < 20; i += 1) bucket.acquire().then(() => times.push(Date.now() - start));

    await vi.advanceTimersByTimeAsync(0);
    expect(times).toHaveLength(5);

    await vi.advanceTimersByTimeAsync(3_000);
    expect(times).toHaveLength(8);

    await vi.advanceTimersByTimeAsync(12_000);
    expect(times).toHaveLength(20);
    for (let k = 0; k < times.length; k += 1) {
      // The k-th grant (0-based) can happen no earlier than (k - capacity + 1) seconds.
      expect(times[k]).toBeGreaterThanOrEqual(Math.max(0, (k - 4) * 1000));
    }
  });

  it('serves waiters strictly FIFO', async () => {
    const bucket = new TokenBucket(1, 1, fakeClock);
    await bucket.acquire();
    const order = [];
    const waiters = [0, 1, 2, 3, 4].map((i) => bucket.acquire().then(() => order.push(i)));
    expect(bucket.getState().queueLength).toBe(5);

    await vi.advanceTimersByTimeAsync(5_000);
    await Promise.all(waiters);
    expect(order).toEqual([0, 1, 2, 3, 4]);
  });

  it('does not let a newcomer jump ahead of queued waiters when tokens partially refill', async () => {
    const bucket = new TokenBucket(5, 1, fakeClock);
    for (let i = 0; i < 5; i += 1) await bucket.acquire();

    await vi.advanceTimersByTimeAsync(500); // 0.5 tokens available
    const order = [];
    const a = bucket.acquire().then(() => order.push('A'));
    expect(bucket.getState().queueLength).toBe(1);

    // A only needs another 500 ms. Partial refill must count towards it.
    await vi.advanceTimersByTimeAsync(499);
    expect(order).toEqual([]);

    // B arrives while A is waiting: it must queue behind A even though a
    // token is about to be available.
    const b = bucket.acquire().then(() => order.push('B'));
    expect(bucket.getState().queueLength).toBe(2);

    await vi.advanceTimersByTimeAsync(1);
    expect(order).toEqual(['A']);

    await vi.advanceTimersByTimeAsync(1_000);
    await Promise.all([a, b]);
    expect(order).toEqual(['A', 'B']);
  });

  it('a newcomer queues behind waiters even if a full token became available', async () => {
    const bucket = new TokenBucket(1, 1, fakeClock);
    await bucket.acquire();
    const order = [];
    const first = bucket.acquire().then(() => order.push('first'));
    // Move the system clock past the refill without firing timers: tokens >= 1
    // but the queue is non-empty, so the newcomer must not take the token.
    vi.setSystemTime(Date.now() + 1_000);
    const second = bucket.acquire().then(() => order.push('second'));
    expect(bucket.getState().queueLength).toBe(2);

    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all([first, second]);
    expect(order).toEqual(['first', 'second']);
  });

  it('only keeps one pending timer at a time', async () => {
    const bucket = new TokenBucket(1, 1, fakeClock);
    await bucket.acquire();
    bucket.acquire();
    bucket.acquire();
    bucket.acquire();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(bucket.getState().queueLength).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(bucket.timer).toBeNull();
  });

  it('getState reflects the refill and queue as time passes', async () => {
    const bucket = new TokenBucket(2, 1, fakeClock);
    await bucket.acquire();
    await bucket.acquire();
    bucket.acquire();
    expect(bucket.getState()).toMatchObject({ tokens: 0, queueLength: 1 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(bucket.getState()).toMatchObject({ tokens: 0, queueLength: 0 });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(bucket.getState().tokens).toBeCloseTo(1.5, 10);
  });
});

describe('TokenBucket timers', () => {
  it('unrefs queued timers so they never keep the process alive', async () => {
    const bucket = new TokenBucket(1, 0.001); // 1000 s per token: timer stays pending
    await bucket.acquire();
    bucket.acquire();
    bucket.acquire();
    try {
      expect(bucket.timer).not.toBeNull();
      expect(bucket.timer.hasRef()).toBe(false);
    } finally {
      clearTimeout(bucket.timer);
    }
  });
});

describe('TokenBucket cancellation', () => {
  it('rejects immediately for an already-aborted signal without consuming a token', async () => {
    const bucket = new TokenBucket(1, 1);
    const controller = new AbortController();
    controller.abort(new Error('gone'));
    await expect(bucket.acquire(controller.signal)).rejects.toThrow('gone');
    expect(bucket.getState().tokens).toBe(1);
  });

  it('removes an aborted waiter from the queue so it never burns a token', async () => {
    let now = 0;
    const bucket = new TokenBucket(1, 1, { now: () => now });
    await bucket.acquire(); // uses the only token
    const controller = new AbortController();
    const cancelled = bucket.acquire(controller.signal);
    const live = bucket.acquire();
    expect(bucket.getState().queueLength).toBe(2);
    controller.abort(new Error('cancelled'));
    await expect(cancelled).rejects.toThrow('cancelled');
    expect(bucket.getState().queueLength).toBe(1);
    // One refill serves the live waiter: the cancelled one did not take its slot.
    now = 1000;
    bucket.drain();
    await live;
    expect(bucket.getState().queueLength).toBe(0);
  });

  it('a waiter served before its signal aborts is unaffected by a later abort', async () => {
    const bucket = new TokenBucket(1, 1);
    const controller = new AbortController();
    await bucket.acquire(controller.signal);
    controller.abort();
    expect(bucket.getState().queueLength).toBe(0);
  });
});
