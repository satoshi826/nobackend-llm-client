// The fetch page in its frame, as FetchDialog shows it in the app: opened for each address a tool asks for. Its
// question is asked in the terminal by the CLI, which reads it in the frame itself, out of this page's reach
import { effect } from '@preact/signals';
import { FETCH_ORIGIN, fetchPageUrl } from '../../src/lib/fetcher/config';
import { FETCH_HELLO, parseFromFetcher, type FetchFailure } from '../../src/lib/fetcher/protocol';
import { fetchRequest } from '../../src/state/fetch-page';
import { h, pageRoot } from '../../vault/dom';

/** opened: told each time the fetch page opens, and each time it is gone */
export function followFetches(opened: (open: boolean) => void) {
  effect(() => {
    const req = fetchRequest.value;
    if (!req) return;
    const frame = h('iframe', { src: fetchPageUrl(req), referrerpolicy: 'no-referrer' });
    let failed: { failure: FetchFailure; asked: boolean } | undefined;
    const heard = (e: MessageEvent) => {
      if (e.origin !== FETCH_ORIGIN || e.source !== frame.contentWindow) return;
      const m = parseFromFetcher(e.data);
      if (m?.type === 'fetch-result') req.done(m);
      if (m?.type === 'fetch-failed') failed = m;
      if (m?.type === 'fetch-close') req.done(failed ? { miss: 'failed', failure: failed.failure, asked: failed.asked } : { miss: 'declined' });
    };
    addEventListener('message', heard);
    frame.addEventListener('load', () => {
      frame.contentWindow?.postMessage(FETCH_HELLO, FETCH_ORIGIN);
    });
    pageRoot().append(frame);
    opened(true);
    return () => {
      removeEventListener('message', heard);
      frame.remove();
      opened(false);
    };
  });
}
