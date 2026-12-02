// The order of every list of chat models (the model picker, the models of side jobs in Settings): one choice, kept in
// the settings, so a list sorted in one place is sorted the same in the others
import { saveSettings, settings } from '../state/settings';
import type { ModelSort } from '../lib/model-list';
import { Select } from './ui';
import { t } from './messages';

const SORTS: ModelSort[] = ['recommended', 'newest', 'name', 'price', 'context'];

export function ModelSortSelect() {
  return (
    <Select aria-label={t('picker.sortLabel')} value={settings.value.modelSort} onChange={(e) => saveSettings({ modelSort: (e.target as HTMLSelectElement).value as ModelSort })}>
      {SORTS.map((k) => (
        <option key={k} value={k}>
          {t(`picker.sort.${k}`)}
        </option>
      ))}
    </Select>
  );
}
