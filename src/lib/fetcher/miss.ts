// Why the fetch page gave nothing back, as a fetch tool (fetch_url, fetch_file) throws it: on its card in the UI
// language, for the model in English, so it can tell a refusal from a failure and act on each.
import { formatNumber, TranslatedError } from '../i18n';
import { MAX_FETCH_BYTES, type FetchFailure } from './protocol';
import { t } from './messages';

/**
 * The user closed the question (after a failure: that failure, and whether the user was asked before it), or the reply
 * was stopped
 */
export type FetchMiss = { miss: 'declined' } | { miss: 'stopped' } | { miss: 'failed'; failure: FetchFailure; asked: boolean };

const failureText = (f: FetchFailure): string => {
  switch (f.kind) {
    case 'status':
      return t('miss.status', { host: f.host, status: String(f.status) });
    case 'unreachable':
      return t(f.relay ? 'miss.unreachableRelay' : 'miss.unreachable', { host: f.host });
    case 'too-big':
      return t('miss.tooBig', { max: formatNumber(MAX_FETCH_BYTES / 1024 / 1024) });
    case 'bad-redirect':
      return t('miss.badRedirect', { host: f.host });
    case 'redirects':
      return t('miss.redirects', { host: f.host });
    case 'broken':
      return t('miss.broken', { host: f.host });
  }
};

export const missError = (m: FetchMiss): TranslatedError => new TranslatedError(() => (m.miss === 'failed' ? failureText(m.failure) : t(m.miss === 'declined' ? 'miss.declined' : 'miss.stopped')));
