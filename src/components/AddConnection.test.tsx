// @vitest-environment jsdom
// The provider picker says "free tier" once, as the heading of its group; each row keeps its own condition
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { keyInfos } from '../state/keys';
import { DEFAULT_SETTINGS, settings } from '../state/settings';
import { getPreset } from '../lib/providers/registry';
import { setLang } from '../lib/i18n';
import { AddConnection } from './AddConnection';

describe('choosing a provider to add', () => {
  it('names the free tier in the group heading, not on each row, and keeps each row’s condition', async () => {
    setLang('en');
    keyInfos.value = {};
    settings.value = { ...DEFAULT_SETTINGS, enabledProviders: [] };
    const box = document.createElement('div');
    document.body.append(box);
    await act(() => render(<AddConnection onAdded={() => {}} />, box));
    const sections = [...box.querySelectorAll('section')];
    expect(sections.map((s) => s.querySelector('h4')?.textContent)).toEqual(['Free tier', 'Others']);
    const free = [...sections[0]!.querySelectorAll('button')];
    expect(free.map((b) => b.querySelector('span')?.textContent)).toEqual([getPreset('gemini').label, getPreset('groq').label]);
    for (const [i, id] of ['gemini', 'groq'].entries()) {
      expect(free[i]!.textContent).toContain(getPreset(id).freeTier);
      expect(free[i]!.textContent).not.toContain('Free tier');
    }
    render(null, box);
  });
});
