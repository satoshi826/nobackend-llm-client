// Builds the CLI's pages into cli/web/: its own page over the app's logic (page/), the key vault and the fetch page, each
// served to its own origin by the CLI (scripts/build-pages.ts, --mock included)
import { buildPages, mockAsked } from '../scripts/build-pages.ts';

buildPages('cli', 'cli/web', { mock: mockAsked(), appConfig: 'cli/vite.config.ts' });
