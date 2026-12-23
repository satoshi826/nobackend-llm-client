// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import type { Conversation } from '../lib/db/schema';
import { conversations } from '../state/conversations';
import { currentId, startNewChat } from '../state/screen/open';
import { ConversationPicker } from './ConversationPicker';

const conv = (id: string, updatedAt: number, extra: Partial<Conversation> = {}): Conversation => ({
  id,
  title: id,
  createdAt: 1,
  updatedAt,
  currentLeafId: null,
  providerId: 'venice',
  modelId: 'm',
  pinned: 0,
  tags: [],
  ...extra
});

const box = document.createElement('div');
document.body.append(box);
afterEach(async () => {
  await act(() => render(null, box));
  conversations.value = [];
  startNewChat();
});

/** The rows' names, in order */
const rows = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] li button')].map((b) => b.textContent?.replace(/\d.*$/, ''));

describe('choosing a conversation', () => {
  it('lists a new chat first, then the conversations most recent first (pinned or not), and a temporary chat only while it is open', async () => {
    conversations.value = [conv('pinned old', 1, { pinned: 1 }), conv('newest', 30), conv('ghost', 20, { temporary: true }), conv('middle', 10)];
    const onPick = vi.fn();
    await act(() => render(<ConversationPicker title="Attach to" onPick={onPick} onClose={() => {}} />, box));
    expect(rows()).toEqual(['新しいチャット', 'newest', 'middle', 'pinned old']);
    await act(() => {
      currentId.value = 'ghost';
    });
    expect(rows()).toEqual(['新しいチャット', 'newest', 'ghost', 'middle', 'pinned old']);
  });

  it('filters by title as the sidebar does, keeping the new chat; a row pressed is the choice, and the dialog closes', async () => {
    conversations.value = [conv('Dinner recipes', 2), conv('Travel checklist', 1)];
    const onPick = vi.fn();
    const onClose = vi.fn();
    await act(() => render(<ConversationPicker title="Attach to" onPick={onPick} onClose={onClose} />, box));
    const field = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    await act(() => {
      field.value = 'travel';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(rows()).toEqual(['新しいチャット', 'Travel checklist']);
    await act(() => document.querySelectorAll<HTMLButtonElement>('[role="dialog"] li button')[1]!.click());
    expect(onClose).toHaveBeenCalled();
    expect(onPick).toHaveBeenCalledWith('Travel checklist');
    await act(() => document.querySelectorAll<HTMLButtonElement>('[role="dialog"] li button')[0]!.click());
    expect(onPick).toHaveBeenLastCalledWith(null);
  });
});
