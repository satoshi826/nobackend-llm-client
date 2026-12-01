// About-app feature: the about_app and list_models tools, offered only while Settings → 情報 turns them on (off by
// default). Importing this module registers them with the core.
import { registerToolView } from '../../components/extensions';
import { settings } from '../../state/settings';
import { registerToolProvider } from '../../state/tool-registry';
import { ABOUT_APP, makeAboutAppTool } from './tool';
import { LIST_MODELS, makeListModelsTool, type ListModelsInput } from './models';
import { t } from './messages';
import { registerRepeatable } from '../../lib/chat/prune';

registerToolProvider({
  id: 'about',
  label: () => t('label'),
  tools: ({ model }) => (settings.value.appInfoTools ? [makeAboutAppTool(model), makeListModelsTool()] : [])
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
    const i = (p.input ?? {}) as ListModelsInput;
    return [i.kind, i.capability, i.provider, i.query].filter(Boolean).join(', ');
  }
});
