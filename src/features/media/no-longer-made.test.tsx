// @vitest-environment jsdom
// A provider that made images and makes none any more (Together, whose key still serves its chat models): what was
// chosen and made with it before
import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import '../index';
import * as repo from '../../lib/db/repo';
import type { Conversation, MessageRecord } from '../../lib/db/schema';
import { setLang } from '../../lib/i18n';
import { EMPTY_KEY_STATUS } from '../../lib/keys/accounts';
import { keyInfos } from '../../state/keys';
import { DEFAULT_SETTINGS, settings } from '../../state/settings';
import { fake } from '../../test-fakes';
import { ImageAnswer, ImageFooter } from './components/Answer';
import { imageModelFor, imageModelsError, loadedImageModels, loadImageModels } from './image/models';
import type { ImageModelInfo } from './image/providers/common';
import { bookmarkImage, setExtra, setImageDefaults } from './image/settings';
import { loadRuntime } from './lazy';
import { imageReady } from './state';

const FLUX = 'black-forest-labs/FLUX.1-schnell';
const flux = (providerId: string, id: string): ImageModelInfo => ({ providerId, id, name: id, privacy: 'unknown', traits: [], promptStyle: 'natural', constraints: { sizes: [] }, pricing: {} });
const conv = fake<Conversation>({ id: 'c', imageMode: true, imageModel: `together|${FLUX}` });

beforeEach(async () => {
  setLang('en');
  settings.value = { ...DEFAULT_SETTINGS, enabledProviders: ['together', 'venice'] };
  await setImageDefaults({ providerId: 'together', model: FLUX, size: '1:1' });
  await setExtra(flux('together', FLUX), 'steps', 6);
  await bookmarkImage(`together|${FLUX}`, 'fast');
  for (const [id, model] of [['together', FLUX], ['venice', 'flux']] as const) await repo.setSetting(`cache:imageModels:v7:${id}`, { at: Date.now(), list: [flux(id, model)] });
});

it('a chat and the settings that chose one of its models use the first model there is, or none', async () => {
  keyInfos.value = { together: { ...EMPTY_KEY_STATUS, present: true }, venice: { ...EMPTY_KEY_STATUS, present: true } };
  await loadRuntime();
  await loadImageModels();
  expect(imageModelsError.value).toBe('');
  expect(imageModelFor(conv)).toMatchObject({ providerId: 'venice', id: 'flux' });
  // With its key alone, no image can be made: as without any key
  keyInfos.value = { together: { ...EMPTY_KEY_STATUS, present: true } };
  await loadImageModels();
  expect([imageReady.value, imageModelsError.value, imageModelFor(conv), await loadedImageModels()]).toEqual([false, '', undefined, []]);
});

it('a picture it made keeps its answer, with the model and the cost', async () => {
  const made = fake<MessageRecord>({
    id: 'a',
    role: 'assistant',
    status: 'done',
    parts: [{ type: 'file', fileId: 'f', name: 'cat.jpg', mimeType: 'image/jpeg', width: 1024, height: 1024 }],
    image: { params: { op: 'generate', providerId: 'together', model: FLUX, prompt: 'a cat', variants: 1, safeMode: true, format: 'webp' }, seed: 7, costUsd: 0.003 }
  });
  // Not in jsdom
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  const box = document.createElement('div');
  await act(() => render(<><ImageAnswer m={made} /><footer><ImageFooter m={made} /></footer></>, box));
  expect(box.querySelector('footer')?.textContent).toMatch(new RegExp(`^${FLUX}1024×1024.*7.*\\$0\\.003`));
  expect(box.textContent).not.toContain('deleted');
  // It cannot be made again there
  expect(box.querySelectorAll('footer button')).toHaveLength(0);
  render(null, box);
});
