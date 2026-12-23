// Builds the web app for the desktop shell into desktop/web/, with the desktop build values: the app, the key vault and
// the fetch page, each served from its own origin by the shell (scripts/build-pages.ts, --mock included)
import { buildPages, mockAsked } from '../scripts/build-pages.ts';

buildPages('desktop', 'desktop/web', { mock: mockAsked() });
