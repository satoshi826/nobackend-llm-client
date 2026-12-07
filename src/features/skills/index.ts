// Skills feature (SKILL.md-compatible instructions with the files of their folder, which file tools and
// run_javascript reach at /skills/<name>/; load_skill).
// Importing this module registers it with the core through extension points.
import { registerComposerAddon, registerSettingsTab, registerToolView, registerUserMessageExtra } from '../../components/extensions';
import { registerMessageTransform } from '../../lib/chat/request';
import { skillsTransform } from './transform';
import { SkillButton, SkillsAbove, UserSkills, skillEntry, skillKeys } from './components/Composer';
import { lazyComponent } from '../../components/lazy';
import { SettingsPanelPlaceholder } from '../../components/placeholders';
import { attachedSkills, takeAttachedSkills } from './state';
import { LOAD_SKILL } from './tools';
import { t } from './messages';

export { allSkills } from './state';

registerComposerAddon({
  id: 'skills',
  Button: SkillButton,
  Above: SkillsAbove,
  onKeyDown: skillKeys,
  hasContent: () => attachedSkills.value.length > 0,
  collect: async () => ({ skills: takeAttachedSkills() }),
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

registerMessageTransform(skillsTransform);
