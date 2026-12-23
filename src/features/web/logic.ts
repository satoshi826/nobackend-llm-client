// The web feature's logic: web_search and fetch_url. Importing this module registers it
import { registerRepeatable } from '../../lib/chat/prune';
import { t } from './messages';
import './state';

// A search or a page read again gives what they gave: their old results may be left out of what is sent
registerRepeatable('web_search', 'fetch_url');

/** What an approval of web_search says beside its query */
export const searchNote = () => t('card.searchNote');
