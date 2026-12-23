// The about-app feature's logic: about_app and list_models. Importing this module registers it
import { registerRepeatable } from '../../lib/chat/prune';
import { settings } from '../../state/settings';
import { registerToolProvider } from '../../state/tool-registry';
import { imageToolOn } from '../media/logic';
import { t } from './messages';
import { LIST_MODELS, makeListModelsTool } from './models';
import { ABOUT_APP, makeAboutAppTool } from './tool';

registerToolProvider({
  id: 'about',
  label: () => t('label'),
  // list_models goes in full only with generate_image, which sends a model to it; else as a line of load_tools
  tools: ({ conv, model }) => [...(settings.value.appInfoTools ? [makeAboutAppTool(model)] : []), makeListModelsTool(conv, !imageToolOn())]
});

// Their old results may be left out of what is sent: called again, they give them again
registerRepeatable(ABOUT_APP, LIST_MODELS);
