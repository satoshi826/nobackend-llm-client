// The web feature's logic: web_search and fetch_url. Importing this module registers it
import { registerRepeatable } from '../../lib/chat/prune';
import './state';

// A search or a page read again gives what they gave: their old results may be left out of what is sent
registerRepeatable('web_search', 'fetch_url');
