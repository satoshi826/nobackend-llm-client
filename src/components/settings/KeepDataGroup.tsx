// Settings → Privacy and data, first (on the web): whether the browser may delete the data (state/keep-data.ts), and the two ways
// to keep it, either of which is enough: the browser keeping it (installed, or asked), or the files with a copy of the
// rest in a folder (where the browser lets the user pick one and keeps the leave to use it, once the app is installed:
// a tab asks for the folder again each visit); each says what it keeps the data from. Then whether
// the app tells the user while the data is at risk (the note, the mark on Settings)
import { appleMobile, dataAtRisk, dataKept, dataMayBeDeleted, filesInFolder, installApp, installPrompt, requestKeepData, runsInstalled } from '../../state/keep-data';
import { saveSettings, settings } from '../../state/settings';
import { showToast } from '../../state/toast';
import { canKeepInFolder, moveToFolder, moving } from '../data-folder';
import { Button, Icon } from '../ui';
import { Group, Row, ToggleRow } from './settings-ui';
import { t } from './messages';
import { t as tc } from '../messages';

function Done({ text }: { text: string }) {
  return (
    <span class="flex items-center gap-1.5 text-xs text-ok">
      <Icon name="check" class="size-3.5" />
      {text}
    </span>
  );
}

export function KeepDataGroup() {
  if (!dataMayBeDeleted) return null;
  const atRisk = dataAtRisk.value;
  const homeScreen = appleMobile && runsInstalled();
  const kept = dataKept.value === true || homeScreen;
  const status = filesInFolder.value ? t('keep.inFolder') : kept ? t('keep.kept') : t('keep.atRisk');
  return (
    <Group title={t('keep.title')} help={t('keep.help')}>
      <Row
        label={status}
        hint={atRisk ? t('keep.atRiskHint') : undefined}
        control={<Icon name={atRisk ? 'shield' : 'check'} class={atRisk ? 'size-4 text-warn' : 'size-4 text-ok'} />}
      />
      <Row
        label={t('keep.browser')}
        hint={t('keep.browserHint')}
        control={
          // Install stays offered while the browser offers it, kept or not: an installed app is more than kept data
          // (a window of its own, a folder's leave kept between visits)
          kept && !installPrompt.value ? (
            <Done text={t('keep.done')} />
          ) : appleMobile ? undefined : (
            <div class="flex flex-wrap items-center justify-end gap-2">
              {kept && <Done text={t('keep.done')} />}
              {installPrompt.value && (
                <Button variant="outline" class="text-xs" onClick={() => void installApp()}>
                  <Icon name="install" class="size-3.5" />
                  {t('privacy.install')}
                </Button>
              )}
              {!kept && (
                <Button
                  variant="outline"
                  class="text-xs"
                  onClick={async () => {
                    const ok = await requestKeepData();
                    showToast(ok ? t('privacy.persistGranted') : t('privacy.persistDenied'), ok ? 'info' : 'error');
                  }}
                >
                  <Icon name="shield" class="size-3.5" />
                  {tc('keep.ask')}
                </Button>
              )}
            </div>
          )
        }
        below={!kept && appleMobile && <p class="text-xs text-warn">{t('privacy.iosHomeScreen')}</p>}
      />
      {canKeepInFolder && (runsInstalled() || filesInFolder.value) && (
        <Row
          label={t('keep.folder')}
          hint={moving.value ?? t('keep.folderHint')}
          control={
            filesInFolder.value ? (
              <Done text={t('keep.done')} />
            ) : (
              <Button variant="outline" class="text-xs" disabled={!!moving.value} onClick={() => void moveToFolder()}>
                <Icon name="folder" class="size-3.5" />
                {tc('keep.toFolder')}
              </Button>
            )
          }
        />
      )}
      <ToggleRow checked={settings.value.dataRiskNotes} onChange={(v) => void saveSettings({ dataRiskNotes: v })} label={t('keep.notes')} hint={t('keep.notesHint')} />
    </Group>
  );
}
