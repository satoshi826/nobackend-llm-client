// The order of every list of chat models (the model picker, the models of side jobs in Settings): one choice, kept in
// the settings, so a list sorted in one place is sorted the same in the others
import { saveSettings, settings } from '../state/settings';
import type { ModelSort } from '../lib/model-list';
import { isOneOf } from '../lib/parse';
import { Select } from './ui';
import { t } from './messages';

const SORTS = ['recommended', 'newest', 'name', 'price', 'context'] as const satisfies readonly ModelSort[];

export function ModelSortSelect() {
  return (
    <Select aria-label={t('picker.sortLabel')} value={settings.value.modelSort} onChange={(e) => {
        const v = e.currentTarget.value;
        if (isOneOf(SORTS, v)) void saveSettings({ modelSort: v });
      }}>
      {SORTS.map((k) => (
        <option key={k} value={k}>
          {t(`picker.sort.${k}`)}
        </option>
      ))}
    </Select>
  );
}
