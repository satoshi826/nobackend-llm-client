// The sandbox feature's own settings
import { defineFeatureSettings } from '../../state/feature-settings';

/** codeNetwork: JavaScript a model runs may fetch from the web, through the app and the fetch page (off by default) */
export const sandboxSettings = defineFeatureSettings('sandbox', { codeNetwork: false });
