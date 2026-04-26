import { describe, expect, it, vi } from 'vitest';
import { JsDebugLaunchBarrier } from '../../src/utils/js-debug-launch-barrier.js';

describe('JsDebugLaunchBarrier', () => {
  it('resolves on started thread events', async () => {
    const barrier = new JsDebugLaunchBarrier(undefined, 5000);
    const promise = barrier.waitUntilReady();

    barrier.onDapEvent('thread', { reason: 'started', threadId: 1 });

    await expect(promise).resolves.toBeUndefined();
  });

  it('does not resolve on exited thread events before timeout', async () => {
    vi.useFakeTimers();
    const barrier = new JsDebugLaunchBarrier(undefined, 5000);
    let resolved = false;
    const promise = barrier.waitUntilReady().then(() => {
      resolved = true;
    });

    barrier.onDapEvent('thread', { reason: 'exited', threadId: 1 });
    await vi.advanceTimersByTimeAsync(1000);

    expect(resolved).toBe(false);

    await vi.advanceTimersByTimeAsync(4000);
    await promise;
    expect(resolved).toBe(true);
    vi.useRealTimers();
  });
});