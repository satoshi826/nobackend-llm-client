// The question a bash line whose code runs or a page tried with preview_page asks on its card when it asked for sites not
// allowed (Settings → Running code, Ask): allow them for the next run, always (added to the list), every site from now on, or not
import { signal } from '@preact/signals';
import type { SiteAnswer } from '../../../lib/sandbox/client';
import { allowOnce, answerSites } from '../../../state/sandbox-sites';

export interface SiteQuestion {
  hosts: string[];
  answer(a: SiteAnswer | null): void;
}

/** Questions waiting for the user, by tool call */
export const siteQuestions = signal<Record<string, SiteQuestion>>({});

/**
 * Ask on the card of `toolCallId`, and do as the user answers: "once" allows the sites for the next run in the
 * conversation `convId`. A stop (the signal) answers null
 */
export function askSites(convId: string, toolCallId: string, hosts: string[], signal: AbortSignal): Promise<SiteAnswer | null> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(null);
    const answer = (a: SiteAnswer | null) => {
      const { [toolCallId]: _, ...rest } = siteQuestions.value;
      siteQuestions.value = rest;
      signal.removeEventListener('abort', stop);
      if (a === 'once') allowOnce(convId, hosts);
      if (!a) return resolve(a);
      void answerSites(a, hosts).then(() => resolve(a));
    };
    const stop = () => answer(null);
    signal.addEventListener('abort', stop, { once: true });
    siteQuestions.value = { ...siteQuestions.value, [toolCallId]: { hosts, answer } };
  });
}
