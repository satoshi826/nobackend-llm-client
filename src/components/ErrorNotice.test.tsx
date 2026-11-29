// @vitest-environment jsdom
// What a failed answer offers for each kind of error
import { describe, expect, it } from 'vitest';
import { render } from 'preact';
import type { MessageError } from '../lib/db/schema';
import { ErrorNotice } from './ErrorNotice';
import { t } from './messages';

/** The labels of the buttons the notice shows for an error, when it may regenerate and another model may answer */
function offered(error: MessageError): string[] {
  const box = document.createElement('div');
  render(<ErrorNotice error={error} retry={() => {}} otherModel={() => {}} />, box);
  return [...box.querySelectorAll('button')].map((b) => b.textContent ?? '');
}

describe('ErrorNotice', () => {
  it('offers another model for a rate limit too: a daily limit may be the model’s own', () => {
    expect(offered({ kind: 'rate-limit', message: 'Rate limited' })).toEqual([t('msg.regenerate'), t('msg.regenerateOther')]);
  });
});
