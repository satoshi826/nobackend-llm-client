import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newWorkerSettled } from './worker-update';

class FakeWorker extends EventTarget {
  state: string;
  constructor(state: string) {
    super();
    this.state = state;
  }
  become(state: string) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

const withRegistration = (reg: object | undefined) => vi.stubGlobal('navigator', { onLine: true, serviceWorker: { getRegistration: () => Promise.resolve(reg) } });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('waiting for a new Service Worker', () => {
  it('does not wait without a worker, or with none installing', async () => {
    vi.stubGlobal('navigator', {});
    expect(await newWorkerSettled(1000)).toBeNull();
    withRegistration(undefined);
    expect(await newWorkerSettled(1000)).toBeNull();
    withRegistration({ installing: null, waiting: null, update: () => Promise.resolve() });
    expect(await newWorkerSettled(1000, { check: true })).toBeNull();
  });

  it('waits until the installing worker activates', async () => {
    const sw = new FakeWorker('installing');
    withRegistration({ installing: sw, waiting: null });
    const done = newWorkerSettled(5000);
    setTimeout(() => sw.become('activated'), 30);
    await vi.advanceTimersByTimeAsync(30);
    expect(await done).toBe(30);
  });

  it('gives up after its limit when the install hangs', async () => {
    withRegistration({ installing: new FakeWorker('installing'), waiting: null });
    const waited = newWorkerSettled(50);
    await vi.advanceTimersByTimeAsync(50);
    expect(await waited).toBe(50);
  });

  it('starts at once after a failed install', async () => {
    withRegistration({ installing: new FakeWorker('redundant'), waiting: null });
    expect(await newWorkerSettled(5000)).toBe(0);
  });
});
