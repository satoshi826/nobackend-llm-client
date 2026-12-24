// @vitest-environment jsdom
// A failed answer's ways to regenerate: in its error notice when it offers any, else in the footer
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import type { MessageError, MessageRecord } from '../../lib/db/schema';
import { messages } from '../../state/screen/open';
import { LOAD_TOOLS } from '../../lib/tools/deferred';
import { models } from '../../state/models';
import { heldEdit } from '../../state/screen/ui';
import { MessageItem } from './MessageItem';
import type { ToolPart } from '../extensions';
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

describe('a reasoning being written, opened', () => {
  it('shows its text in blocks of lines that stay as it grows, and as it is once written', async () => {
    const answer = (text: string, status: 'streaming' | 'done'): MessageRecord => ({ id: 'r', conversationId: 'c', parentId: null, role: 'assistant', parts: [{ type: 'reasoning', text, state: status }], createdAt: 1, status });
    const box = document.createElement('div');
    let text = 'Thinking.\n';
    await act(() => render(<MessageItem m={answer(text, 'streaming')} />, box));
    await act(() => box.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click());
    const shown = () => box.querySelector('[aria-expanded="true"]')!.parentElement!.lastElementChild!;
    let first: Element | null = null;
    for (let i = 0; i < 60; i++) {
      text += `Line ${i}${i % 7 ? '' : '\n'}\n`;
      await act(() => render(<MessageItem m={answer(text, 'streaming')} />, box));
      first ??= shown().querySelector('span.block');
      expect(shown().textContent).toBe(text);
    }
    expect(shown().querySelectorAll('span.block').length).toBeGreaterThan(3);
    expect(shown().querySelector('span.block')).toBe(first);
    await act(() => render(<MessageItem m={answer(text, 'done')} />, box));
    expect(shown().querySelector('span.block')).toBeNull();
    expect(shown().textContent).toBe(text);
  });
});

describe('an answer of a model on this machine', () => {
  const local = (loaded: boolean) => {
    models.value = [{ id: 'm', providerId: 'local', name: 'M', capabilities: {}, privacy: 'device', source: 'fetched', local: { loaded } }];
  };
  const shown = async (m: Partial<MessageRecord>, providerId = 'local') => {
    const box = document.createElement('div');
    await act(() => render(<MessageItem m={{ id: 'a', conversationId: 'c', parentId: null, role: 'assistant', parts: [], createdAt: 1, status: 'done', ...m, meta: { providerId, model: 'm', ...m.meta } }} />, box));
    const text = box.textContent;
    render(null, box);
    return text;
  };

  it('says that the server is loading the model until it has', async () => {
    local(false);
    expect(await shown({ status: 'streaming' })).toContain(t('msg.loadingModel'));
    local(true);
    expect(await shown({ status: 'streaming' })).toContain(t('msg.waiting'));
  });

  it('says that it waits for the model only while it does: a tool that runs, or asks the user, says so on its card, and an empty line keeps the place', async () => {
    local(true);
    const under = async (state: ToolPart['state'], name = 'bash') => {
      const text = await shown({ status: 'streaming', parts: [{ type: 'tool', toolCallId: 't', name, argsText: '{}', input: {}, state }] });
      return text.endsWith(t('msg.waiting')) ? 'waiting' : text.endsWith('\u00a0') ? 'its place' : 'nothing';
    };
    for (const state of ['input-available', 'approval-requested'] as const) expect(await under(state), state).toBe('its place');
    for (const state of ['input-streaming', 'output-available', 'output-error', 'approval-responded'] as const) expect(await under(state), state).toBe('waiting');
    expect(await under('input-available', LOAD_TOOLS)).toBe('waiting');
  });

  it('tells how fast it was written, unless it was too short to tell; not of a provider’s model', async () => {
    local(true);
    const timed = (outputMs: number) => ({ meta: { usage: { inputTokens: 5, outputTokens: 90, outputMs } } });
    expect(await shown(timed(2000))).toContain(t('msg.speed', { n: '45' }));
    const unit = t('msg.speed', { n: '' }).trim();
    expect(await shown(timed(100))).not.toContain(unit);
    expect(await shown(timed(2000), 'venice')).not.toContain(unit);
  });
});
