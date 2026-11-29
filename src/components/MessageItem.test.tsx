// @vitest-environment jsdom
// A failed answer's ways to regenerate: each shows once, in its error notice when it offers it, else in the footer
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { render } from 'preact';
import type { MessageError, MessageRecord } from '../lib/db/schema';
import { messages } from '../state/conversations';
import { MessageItem } from './MessageItem';
import { t } from './messages';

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
  it('shows regenerate and another model once each, in the error notice when it offers them, else in the footer', () => {
    expect(regenerateControls({ kind: 'rate-limit', message: 'Rate limited' })).toEqual({ again: ['notice'], other: ['notice'] });
    expect(regenerateControls({ kind: 'auth', message: 'Refused' })).toEqual({ again: ['notice'], other: ['footer'] });
    expect(regenerateControls({ kind: 'model-unavailable', message: 'Gone' })).toEqual({ again: ['footer'], other: ['notice'] });
    expect(regenerateControls({ kind: 'host-mismatch', message: 'Refused' })).toEqual({ again: ['footer'], other: ['footer'] });
  });
});
