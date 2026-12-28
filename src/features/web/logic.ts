// The web feature's logic: web_search and fetch_url. Importing this module registers it
import { registerRepeatable } from '../../lib/chat/prune';
import { formatNumber } from '../../lib/i18n';
import { t } from './messages';
import { resultsAsked } from './tools';
import './state';

// A search or a page read again gives what they gave: their old results may be left out of what is sent
registerRepeatable('web_search', 'fetch_url');

/** What an approval of web_search says beside its query: where it goes, and how many results it asks for */
export const searchNote = ({ input }: { input?: unknown }) => {
  const n = resultsAsked(input);
  return t(n === 1 ? 'card.searchNoteOne' : 'card.searchNote', { n: formatNumber(n) });
};
