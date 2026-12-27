// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import type { UsageRecord } from '../../../lib/usage';
import { UsageTab } from './UsageTab';

// Before the tab reads the time: later ones are not in its period
const AT = Date.now();
const spent = (id: string, providerId: string, costUsd: number): UsageRecord => ({ id, at: AT, providerId, model: 'm', kind: 'chat', inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, reasoningTokens: 0, costUsd });
vi.mock('../state', () => ({ clearUsage: vi.fn(), listUsage: async () => [spent('a', 'venice', 0.002), spent('b', 'openai', 0.001)] }));

it('draws a step to its whole height however little it cost', async () => {
  // Not in jsdom
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const box = document.createElement('div');
  document.body.append(box);
  await act(() => render(<UsageTab />, box));
  await vi.waitFor(() => expect(box.querySelector('[role=img]')).not.toBeNull());
  const parts = [...box.querySelectorAll<HTMLElement>('[role=img] [style*=flex-grow]')].map((el) => Number(el.style.flexGrow));
  expect(parts.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  render(null, box);
  box.remove();
});
