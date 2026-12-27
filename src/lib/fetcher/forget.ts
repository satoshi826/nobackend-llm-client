// Asks a fetch page on an origin of its own to forget what it keeps there (FETCH_KEEPS), which the app cannot reach
import { inTime } from '../in-time';
import { FETCH_ORIGIN, fetchPageUrl } from './config';
import { FETCH_HELLO, parseFromFetcher } from './protocol';

/** The longest a fetch page that does not answer holds up the deletion of the rest */
const FORGET_MS = 3000;

/** Resolves once the page says that it is gone; fails when it does not (out of reach, refused by the browser, or an older build of the page) */
export async function forgetOnFetchPage(): Promise<void> {
  const frame = document.createElement('iframe');
  frame.src = fetchPageUrl({ view: 'clear' });
  frame.referrerPolicy = 'no-referrer';
  frame.hidden = true;
  let stop = () => {};
  const forgotten = new Promise<void>((resolve) => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin === FETCH_ORIGIN && e.source === frame.contentWindow && parseFromFetcher(e.data)?.type === 'fetch-forgotten') resolve();
    };
    addEventListener('message', onMessage);
    stop = () => removeEventListener('message', onMessage);
  });
  frame.addEventListener('load', () => {
    frame.contentWindow?.postMessage(FETCH_HELLO, FETCH_ORIGIN);
  });
  document.body.append(frame);
  try {
    await inTime(forgotten, FORGET_MS);
  } finally {
    stop();
    frame.remove();
  }
}
