/** Source-specific collection limits and cancellable pacing shared across data feeds. */
import { getEventListeners } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { boundedInteger } from '../src/server/collectors/options.ts';
import { waitForDouyinRead } from '../src/server/douyin-search.ts';

afterEach(() => { vi.useRealTimers(); });

it('enforces each source’s inclusive limits without rounding a requested count', () => {
  expect(boundedInteger(0, 'delay', 0, 10)).toBe(0);
  expect(boundedInteger(10, 'limit', 1, 10)).toBe(10);
  for (const value of [0, 10.5, 11, NaN, Infinity]) {
    expect(() => boundedInteger(value, 'limit', 1, 10)).toThrow(new TypeError('limit must be an integer in 1..10'));
  }
});

it('rejects with the caller’s reason before or during a wait and cancels the timer', async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const reason = new Error('cancel collection');
  const delayed = waitForDouyinRead(1000, owner.signal);
  expect(vi.getTimerCount()).toBe(1);
  owner.abort(reason);
  await expect(delayed).rejects.toBe(reason);
  await expect(waitForDouyinRead(1000, owner.signal)).rejects.toBe(reason);
  expect(vi.getTimerCount()).toBe(0);
  expect(getEventListeners(owner.signal, 'abort')).toHaveLength(0);
});

it('releases the abort listener when the interval expires', async () => {
  vi.useFakeTimers();
  const { signal } = new AbortController();
  const wait = waitForDouyinRead(50, signal);
  expect(getEventListeners(signal, 'abort')).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(50);
  await wait;
  expect(getEventListeners(signal, 'abort')).toHaveLength(0);
});
