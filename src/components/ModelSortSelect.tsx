// The order of every list of chat models (the model picker, the models of side jobs in Settings): one choice, kept in
// the settings, so a list sorted in one place is sorted the same in the others
import { saveSettings, settings } from '../state/settings';
import { MODEL_SORTS } from '../lib/model-list';
import { isOneOf } from '../lib/parse';
import { Select } from './ui';
import { t } from './messages';

export function ModelSortSelect() {
  return (
    <Select aria-label={t('picker.sortLabel')} value={settings.value.modelSort} onChange={(e) => {
        const v = e.currentTarget.value;
        if (isOneOf(MODEL_SORTS, v)) void saveSettings({ modelSort: v });
      }}>
      {MODEL_SORTS.map((k) => (
        <option key={k} value={k}>
          {t(`picker.sort.${k}`)}
        </option>
      ))}
    </Select>
  );
}
