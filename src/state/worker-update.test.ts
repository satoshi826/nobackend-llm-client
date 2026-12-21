import { afterEach, describe, expect, it, vi } from 'vitest';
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

afterEach(() => vi.unstubAllGlobals());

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
    const waited = await done;
    expect(waited).toBeGreaterThanOrEqual(20);
    expect(waited).toBeLessThan(2000);
  });

  it('gives up after its limit when the install hangs', async () => {
    withRegistration({ installing: new FakeWorker('installing'), waiting: null });
    const waited = await newWorkerSettled(50);
    expect(waited).toBeGreaterThanOrEqual(40);
  });

  it('starts at once after a failed install', async () => {
    withRegistration({ installing: new FakeWorker('redundant'), waiting: null });
    expect(await newWorkerSettled(5000)).toBeLessThan(100);
  });
});
