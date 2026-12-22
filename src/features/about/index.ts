// About-app feature: about_app, offered only while Settings → 情報 turns it on (off by default), and list_models.
// Importing this module registers them with the core.
import { registerToolView } from '../../components/extensions';
import { imageToolOn } from '../media';
import { settings } from '../../state/settings';
import { registerToolProvider } from '../../state/tool-registry';
import { ABOUT_APP, makeAboutAppTool } from './tool';
import { LIST_MODELS, makeListModelsTool } from './models';
import { fieldsOf, stringOf } from '../../lib/parse';
import { t } from './messages';
import { registerRepeatable } from '../../lib/chat/prune';

registerToolProvider({
  id: 'about',
  label: () => t('label'),
  // list_models goes in full only with generate_image, which sends a model to it; else as a line of load_tools
  tools: ({ conv, model }) => [...(settings.value.appInfoTools ? [makeAboutAppTool(model)] : []), makeListModelsTool(conv, !imageToolOn())]
});

// Their old results may be left out of what is sent: called again, they give them again
registerRepeatable(ABOUT_APP, LIST_MODELS);

registerToolView({
  names: [ABOUT_APP],
  label: () => t('aboutApp'),
  icon: 'info',
  summary: () => ''
});

registerToolView({
  names: [LIST_MODELS],
  label: () => t('listModels'),
  icon: 'list',
  summary: (p) => {
    const i = fieldsOf(p.input);
    return [i.kind, i.capability, i.provider, i.query].map(stringOf).filter(Boolean).join(', ');
  }
});
