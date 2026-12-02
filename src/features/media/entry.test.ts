// "Create an image" on a new chat's empty screen: offered as the Image chip is, while image mode is off, and it turns the
// mode on as the chip does
import { signal } from '@preact/signals';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '../../lib/db/schema';

const ready = signal(false);
const setImageMode = vi.fn(async () => {});
vi.mock(import('./image/models'), async (original) => ({ ...(await original()), imageReady: ready as never, setImageMode }));

const { imageEntry } = await import('./components/Composer');
const conv = (o: Partial<Conversation> = {}) => ({ id: 'c', ...o }) as Conversation;

beforeEach(() => {
  ready.value = true;
  setImageMode.mockClear();
});

describe('the image entry', () => {
  it('is offered while a provider makes images and no mode has the input box', () => {
    expect(imageEntry.shown!(conv())).toBe(true);
    expect(imageEntry.shown!(conv({ imageMode: true }))).toBe(false);
    expect(imageEntry.shown!(conv({ videoMode: true }))).toBe(false);
    ready.value = false;
    expect(imageEntry.shown!(conv())).toBe(false);
  });

  it('turns image mode on', () => {
    if ('run' in imageEntry) imageEntry.run();
    expect(setImageMode).toHaveBeenCalledWith(true);
  });
});
