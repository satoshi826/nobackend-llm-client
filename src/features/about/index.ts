// About-app feature: the about_app tool, offered only while Settings → 情報 turns it on (off by default). Importing
// this module registers it with the core.
import { registerToolView } from '../../components/extensions';
import { settings } from '../../state/settings';
import { registerToolProvider } from '../../state/tool-registry';
import { ABOUT_APP, makeAboutAppTool } from './tool';
import { t } from './messages';

registerToolProvider({
  id: 'about',
  label: () => t('label'),
  tools: ({ model }) => (settings.value.aboutAppTool ? [makeAboutAppTool(model)] : [])
});

registerToolView({
  names: [ABOUT_APP],
  label: () => t('label'),
  icon: 'info',
  summary: () => ''
});
