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
  it('offers another model wherever it offers to regenerate: a daily limit may be the model’s own, a key the provider’s', () => {
    expect(offered({ kind: 'rate-limit', message: 'Rate limited' })).toEqual([t('msg.regenerate'), t('msg.regenerateOther')]);
    expect(offered({ kind: 'server', message: 'Failed' })).toEqual([t('msg.regenerate'), t('msg.regenerateOther')]);
    // Fixing the key comes first
    expect(offered({ kind: 'auth', message: 'Refused' })).toEqual([t('error.openKeys'), t('msg.regenerate'), t('msg.regenerateOther')]);
  });

  it('offers only another model where the same request would fail again, and nothing where neither helps', () => {
    expect(offered({ kind: 'model-unavailable', message: 'Gone' })).toEqual([t('msg.regenerateOther')]);
    expect(offered({ kind: 'host-mismatch', message: 'Refused' })).toEqual([]);
  });
});
