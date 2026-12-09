// @vitest-environment jsdom
// A failed answer's ways to regenerate: in its error notice when it offers any, else in the footer
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import type { MessageError, MessageRecord } from '../../lib/db/schema';
import { messages } from '../../state/conversations';
import { heldEdit } from '../../state/ui';
import { MessageItem } from './MessageItem';
import { t } from '../messages';

/** Where a failed answer offers to regenerate (↻) and to with another model (▾): the error notice or the footer */
function regenerateControls(error: MessageError) {
  const question: MessageRecord = { id: 'q', conversationId: 'c', parentId: null, role: 'user', parts: [{ type: 'text', text: 'Hi' }], createdAt: 1, status: 'done' };
  const answer: MessageRecord = { id: 'a', conversationId: 'c', parentId: 'q', role: 'assistant', parts: [], createdAt: 2, status: 'error', error, meta: { providerId: 'venice', model: 'm' } };
  messages.value = [question, answer];
  const box = document.createElement('div');
  render(<MessageItem m={answer} />, box);
  const buttons = [...box.querySelectorAll('button')];
  // The notice's buttons say what they do; the footer's are icons named by their label
  const where = (label: string) => [...buttons.filter((b) => b.textContent === label).map(() => 'notice'), ...buttons.filter((b) => b.getAttribute('aria-label') === label).map(() => 'footer')];
  return { again: where(t('msg.regenerate')), other: where(t('msg.regenerateOther')) };
}

describe('a failed answer', () => {
  it('offers to regenerate in its error notice only, when the notice offers it; else in the footer, as any answer', () => {
    expect(regenerateControls({ kind: 'rate-limit', message: 'Rate limited' })).toEqual({ again: ['notice'], other: ['notice'] });
    expect(regenerateControls({ kind: 'auth', message: 'Refused' })).toEqual({ again: ['notice'], other: ['notice'] });
    expect(regenerateControls({ kind: 'model-unavailable', message: 'Gone' })).toEqual({ again: [], other: ['notice'] });
    expect(regenerateControls({ kind: 'host-mismatch', message: 'Refused' })).toEqual({ again: ['footer'], other: ['footer'] });
  });
});

describe('an edited message that could not be sent', () => {
  it('opens its edit box again with the text when it shows', async () => {
    const question: MessageRecord = { id: 'q', conversationId: 'c', parentId: null, role: 'user', parts: [{ type: 'text', text: 'Hi' }], createdAt: 1, status: 'done' };
    messages.value = [question];
    heldEdit.value = { messageId: 'q', text: 'Hi again' };
    const box = document.createElement('div');
    await act(() => render(<MessageItem m={question} />, box));
    expect(box.querySelector('textarea')?.value).toBe('Hi again');
    // Once: closing it does not bring it back
    expect(heldEdit.value).toBeNull();
  });
});
