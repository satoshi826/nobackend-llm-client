// Skills feature (SKILL.md-compatible instructions with the files of their folder, which file tools and
// the shell reach at /skills/<name>/; load_skill).
// Importing this module registers what shows them with the core through extension points, and their logic (logic.ts).
import './logic';
import { registerComposerAddon, registerSettingsTab, registerToolView, registerUserMessageExtra } from '../../components/extensions';
import { SkillButton, SkillsAbove, UserSkills, skillEntry, skillKeys } from './components/Composer';
import { lazyComponent } from '../../components/lazy';
import { SettingsPanelPlaceholder } from '../../components/placeholders';
import { LOAD_SKILL } from './tools';
import { t } from './messages';

registerComposerAddon({
  id: 'skills',
  Button: SkillButton,
  Above: SkillsAbove,
  onKeyDown: skillKeys,
  entry: skillEntry
});
registerUserMessageExtra(UserSkills);
registerToolView({
  names: [LOAD_SKILL],
  label: () => t('skill'),
  icon: 'book',
  editableField: { key: 'name', label: () => t('nameField') },
  doneStatus: () => t('tool.loaded')
});
registerSettingsTab({ id: 'skills', label: () => t('tabLabel'), icon: 'book', Component: lazyComponent(() => import('./components/SkillsTab').then((m) => m.SkillsTab), { placeholder: SettingsPanelPlaceholder }) });
