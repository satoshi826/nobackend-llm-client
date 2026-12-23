// About-app feature: about_app, offered only while Settings → 情報 turns it on (off by default), and list_models.
// Importing this module registers what shows them with the core, and their logic (logic.ts).
import './logic';
import { registerToolView } from '../../components/extensions';
import { ABOUT_APP } from './tool';
import { LIST_MODELS } from './models';
import { fieldsOf, stringOf } from '../../lib/parse';
import { t } from './messages';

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
