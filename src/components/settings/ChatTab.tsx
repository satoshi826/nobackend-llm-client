// Settings → チャット: the instructions for every chat (and what AGENTS.md adds), generation, reply suggestions, compaction,
// the background (notifications, and answering on a phone or a tablet)
import { useState } from 'preact/hooks';
import { saveSettings, settings, textSettings } from '../../state/settings';
import { canNotify, setNotifications } from '../../state/screen/attention';
import { MOST_BY_ITSELF } from '../../state/go-on';
import { keepAliveOffered } from '../../state/screen/keep-alive';
import { formatNumber } from '../../lib/i18n';
import { Select, TextArea, TextField } from '../ui';
import { Group, ModelChoice, Row, ToggleRow } from './settings-ui';
import { t } from './messages';

export function ChatTab() {
  const s = settings.value;
  return (
    <div class="space-y-8">
      <Group title={t('chat.instructionsTitle')}>
        <Row
          label={t('chat.instructions')}
          hint={t('chat.instructionsHint')}
          help={t('chat.instructionsHelp')}
          below={
            <TextArea
              class="h-36 w-full"
              aria-label={t('chat.instructions')}
              placeholder={t('chat.instructionsPlaceholder')}
              value={textSettings.value.value.instructions}
              onInput={(e) => void textSettings.save({ instructions: e.currentTarget.value })}
            />
          }
        />
      </Group>

      <Group title={t('chat.display')} help={t('chat.generationHelp')}>
        <Row
          label={t('chat.temperature')}
          control={
            <TextField
              type="number"
              min={0}
              max={2}
              step={0.1}
              class="w-24"
              aria-label={t('chat.temperature')}
              placeholder={t('chat.temperatureDefault')}
              value={s.temperature ?? ''}
              onChange={(e) => {
                const v = e.currentTarget.value;
                void saveSettings({ temperature: v === '' ? null : Math.max(0, Math.min(2, Number(v))) });
              }}
            />
          }
        />
        <Row
          label={t('chat.toolSteps')}
          help={t('chat.toolStepsHelp')}
          control={
            <Select aria-label={t('chat.toolSteps')} value={String(s.maxToolSteps)} onChange={(e) => saveSettings({ maxToolSteps: Number(e.currentTarget.value) })}>
              {[10, 25, 50, 100].map((n) => (
                <option key={n} value={n}>
                  {t('chat.toolStepsOption', { n: formatNumber(n) })}
                </option>
              ))}
            </Select>
          }
        />
        <ToggleRow checked={s.goOnAfterTasks} onChange={(v) => saveSettings({ goOnAfterTasks: v })} label={t('chat.goOn')} hint={t('chat.goOnHint')} help={t('chat.goOnHelp', { n: formatNumber(MOST_BY_ITSELF) })} />
      </Group>

      <Group title={t('chat.suggestions')}>
        <ToggleRow
          checked={s.replySuggestions}
          onChange={(v) => saveSettings({ replySuggestions: v })}
          label={t('chat.suggestionsToggle')}
          hint={t('chat.suggestionsCost')}
          help={t('chat.suggestionsHelp')}
        >
          <Row
            label={t('chat.suggestionCount')}
            control={
              <Select aria-label={t('chat.suggestionCount')} value={String(s.suggestionCount)} onChange={(e) => saveSettings({ suggestionCount: Number(e.currentTarget.value) })}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {t('chat.suggestionCountOption', { n })}
                  </option>
                ))}
              </Select>
            }
          />
          <Row
            label={t('chat.suggestionTurns')}
            control={
              <Select aria-label={t('chat.suggestionTurns')} value={String(s.suggestionTurns)} onChange={(e) => saveSettings({ suggestionTurns: Number(e.currentTarget.value) })}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {t('chat.suggestionTurnsOption', { n })}
                  </option>
                ))}
              </Select>
            }
          />
          <Row label={t('chat.suggestionModel')} below={<ModelChoice label={t('chat.suggestionModel')} value={s.suggestionModel} onChange={(v) => saveSettings({ suggestionModel: v })} />} />
        </ToggleRow>
      </Group>

      <Group title={t('chat.length')} help={`${t('chat.lengthHelp')}\n\n${t('chat.cacheNote')}`}>
        <ToggleRow checked={s.autoCompact} onChange={(v) => saveSettings({ autoCompact: v })} label={t('chat.autoCompact')} hint={t('chat.autoCompactDesc')}>
          <Row
            label={t('chat.compactThreshold')}
            control={
              <Select aria-label={t('chat.compactThreshold')} value={String(Math.round(s.compactThreshold * 100))} onChange={(e) => saveSettings({ compactThreshold: Number(e.currentTarget.value) / 100 })}>
                {[50, 60, 70, 80, 90].map((v) => (
                  <option key={v} value={v}>
                    {t('chat.compactThresholdOption', { n: formatNumber(v) })}
                  </option>
                ))}
              </Select>
            }
          />
        </ToggleRow>
        <Row label={t('chat.compactModel')} below={<ModelChoice label={t('chat.compactModel')} value={s.compactModel} onChange={(v) => saveSettings({ compactModel: v })} />} />
        <ToggleRow checked={s.resendReasoning} onChange={(v) => saveSettings({ resendReasoning: v })} label={t('chat.resendReasoning')} hint={t('chat.resendReasoningDesc')} help={t('chat.resendReasoningHelp')} />
      </Group>

      {(canNotify() || keepAliveOffered) && <BackgroundGroup />}
    </div>
  );
}

/** What happens while the app is not in front. Notifications are on only while the browser grants them: turning them on
 * asks the browser, and says so when the browser blocks them */
function BackgroundGroup() {
  const [permission, setPermission] = useState(canNotify() ? Notification.permission : 'default');
  const s = settings.value;
  return (
    <Group title={t('chat.background')}>
      {canNotify() && (
        <ToggleRow
          checked={s.notifications && permission === 'granted'}
          onChange={(v) => void setNotifications(v).then(setPermission)}
          label={t('chat.notify')}
          hint={permission === 'denied' ? t('chat.notifyBlocked') : t('chat.notifyHint')}
          help={t('chat.notifyHelp')}
        />
      )}
      {keepAliveOffered && (
        <ToggleRow
          checked={s.keepAnswering}
          onChange={(v) => saveSettings({ keepAnswering: v })}
          label={t('chat.keepAnswering')}
          hint={t('chat.keepAnsweringHint')}
          help={t('chat.keepAnsweringHelp')}
        />
      )}
    </Group>
  );
}
