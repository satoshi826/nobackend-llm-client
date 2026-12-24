// @vitest-environment jsdom
// What joins the list changes nothing it shows: older messages read later, and a waiting message as it is taken in
import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import type { MessageRecord } from '../../lib/db/schema';
import { conversations } from '../../state/conversations';
import { currentId, messages, shownId } from '../../state/screen/open';
import { sentAs, setTurn } from '../../state/waiting';
import { MessageList } from './MessageList';

class Unobserved {
  observe() {}
  disconnect() {}
}
beforeAll(() => {
  vi.stubGlobal('IntersectionObserver', Unobserved);
  vi.stubGlobal('ResizeObserver', Unobserved);
});
afterAll(() => vi.unstubAllGlobals());

const msg = (i: number): MessageRecord => ({ id: `m${i}`, conversationId: 'c', parentId: i ? `m${i - 1}` : null, role: i % 2 ? 'assistant' : 'user', parts: [{ type: 'text', text: `message ${i}` }], createdAt: i + 1, status: 'done' });

describe('the message list', () => {
  it('keeps the messages it shows when the older ones are read', async () => {
    const all = Array.from({ length: 40 }, (_, i) => msg(i));
    conversations.value = [{ id: 'c', title: 'c', createdAt: 1, updatedAt: 1, currentLeafId: 'm39', providerId: 'venice', modelId: 'm', pinned: 0, tags: [] }];
    currentId.value = shownId.value = 'c';
    messages.value = all.slice(24);
    const box = document.createElement('div');
    await act(() => render(<MessageList />, box));
    const shown = () => [...box.querySelectorAll('[data-message-id]')].map((e) => e.getAttribute('data-message-id'));
    const latest = Array.from({ length: 8 }, (_, i) => `m${32 + i}`);
    expect(shown()).toEqual(latest);
    await act(() => {
      messages.value = [...all.slice(0, 24), ...messages.value];
    });
    expect(shown()).toEqual(latest);
    // A new message at the end joins them
    await act(() => {
      conversations.value = [{ ...conversations.value[0]!, currentLeafId: 'm40' }];
      messages.value = [...messages.value, msg(40)];
    });
    expect(shown()).toEqual([...latest, 'm40']);
    render(null, box);
  });

  it('shows a waiting message at the end, and keeps its element as it becomes one of the conversation', async () => {
    const d = { text: 'second thought', attachments: [] };
    const conv = { id: 'c', title: 'c', createdAt: 1, updatedAt: 1, currentLeafId: 'm1', providerId: 'venice', modelId: 'm', pinned: 0 as const, tags: [] };
    setTurn('c', 'next');
    conversations.value = [{ ...conv, waiting: [d] }];
    currentId.value = shownId.value = 'c';
    messages.value = [msg(0), msg(1)];
    const box = document.createElement('div');
    await act(() => render(<MessageList />, box));
    const last = () => [...box.querySelectorAll('[data-message-id]')].at(-1)!;
    const standing = last();
    const actions = () => [...last().querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    expect(standing.textContent).toContain('second thought');
    expect(actions()).toContain('入力欄に戻す: second thought');
    await act(() => {
      setTurn('c', undefined);
      messages.value = [...messages.value, { ...msg(2), id: sentAs(d).id, parts: [{ type: 'text', text: d.text }] }];
      conversations.value = [{ ...conv, currentLeafId: sentAs(d).id }];
    });
    expect(last()).toBe(standing);
    expect(actions()).not.toContain('入力欄に戻す: second thought');
    render(null, box);
  });
});
