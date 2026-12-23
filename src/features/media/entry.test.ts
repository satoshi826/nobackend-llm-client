// "Create an image" on a new chat's empty screen: offered as the Image chip is, while image mode is off, and it turns the
// mode on as the chip does
import { signal } from '@preact/signals';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '../../lib/db/schema';
import { fake } from '../../test-fakes';

const ready = signal(false);
const setImageMode = vi.fn(async () => {});
vi.mock(import('./state'), async (original) => ({ ...(await original()), imageReady: ready, setImageMode }));

const { currentConv } = await import('../../state/screen/open');
const { imageEntry } = await import('./components/Composer');
const conv = (o: Partial<Conversation> = {}) => fake<Conversation>({ id: 'c', ...o });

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
    imageEntry.run();
    expect(setImageMode).toHaveBeenCalledWith(currentConv.value.id, true);
  });
});
