// @vitest-environment jsdom
// A long conversation's older messages, read after its latest ones show, change nothing on screen
import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import type { Conversation, MessageRecord } from '../../lib/db/schema';
import { conversations, currentId, messages, shownId } from '../../state/conversations';
import { MessageList } from './MessageList';

class Unobserved {
  observe() {}
  disconnect() {}
}
const saved = { io: globalThis.IntersectionObserver, ro: globalThis.ResizeObserver };
beforeAll(() => {
  globalThis.IntersectionObserver = Unobserved as unknown as typeof IntersectionObserver;
  globalThis.ResizeObserver = Unobserved as unknown as typeof ResizeObserver;
});
afterAll(() => {
  globalThis.IntersectionObserver = saved.io;
  globalThis.ResizeObserver = saved.ro;
});

const msg = (i: number): MessageRecord => ({ id: `m${i}`, conversationId: 'c', parentId: i ? `m${i - 1}` : null, role: i % 2 ? 'assistant' : 'user', parts: [{ type: 'text', text: `message ${i}` }], createdAt: i + 1, status: 'done' });

describe('the message list', () => {
  it('keeps the messages it shows when the older ones are read', async () => {
    const all = Array.from({ length: 40 }, (_, i) => msg(i));
    conversations.value = [{ id: 'c', title: 'c', createdAt: 1, updatedAt: 1, currentLeafId: 'm39', providerId: 'venice', modelId: 'm', pinned: 0, tags: [] } as Conversation];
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
      conversations.value = [{ ...conversations.value[0], currentLeafId: 'm40' }];
      messages.value = [...messages.value, msg(40)];
    });
    expect(shown()).toEqual([...latest, 'm40']);
    render(null, box);
  });
});
