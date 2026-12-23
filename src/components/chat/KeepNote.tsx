// The note that the browser may delete the data (state/keep-data.ts), shown above the input box, where it counts as
// part of what floats over the list (the list makes room for it, so nothing is hidden under it). It comes to someone
// who has used the app a while (three saved conversations, a skill, or a week since the first conversation), once an
// answer has ended, while the data is at risk and the user has not turned these notes off; closed or taken, it comes
// back 5 days later. It offers the strongest way this browser has to keep the data: the files, with a copy of the
// rest, in a folder (an installed app on Chromium on a computer, which keeps the folder's leave between visits), installing (the browser's offer), the steps to install from Chrome's
// menu (Android) or to add the app to the Home Screen (iPhone, iPad), or asking the browser; and all the ways, in
// Settings → Privacy and data
import { conversations } from '../../state/conversations';
import { appleMobile, installApp, installPrompt, NOTE_AGAIN, requestKeepData, runsInstalled, skillsStored, warnDataAtRisk, WEEK } from '../../state/keep-data';
import { isStreaming } from '../../state/screen/open';
import { saveSettings, settings } from '../../state/settings';
import { openSettings } from '../../state/screen/ui';
import { showToast } from '../../state/toast';
import { canKeepInFolder, moveToFolder } from '../data-folder';
import { androidChromeTab } from '../device';
import { Button, Icon } from '../ui';
import { around, t as tc } from '../messages';
import { t as ts } from '../settings/messages';
import { t } from './messages';

type Way = 'folder' | 'install' | 'ios' | 'android' | 'ask';

/** Has the user used the app a while: what they would lose is worth a note */
function usedAWhile() {
  const saved = conversations.value.filter((c) => !c.temporary);
  if (saved.length >= 3 || skillsStored.value > 0) return true;
  return saved.some((c) => Date.now() - c.createdAt >= WEEK);
}

export function KeepNote() {
  const last = settings.value.keepNoteAt;
  if (!warnDataAtRisk.value || isStreaming.value || (last && Date.now() - last < NOTE_AGAIN) || !usedAWhile()) return null;
  const way: Way = canKeepInFolder && runsInstalled() ? 'folder' : installPrompt.value ? 'install' : appleMobile ? 'ios' : androidChromeTab ? 'android' : 'ask';
  const close = () => void saveSettings({ keepNoteAt: Date.now() });
  const take = async () => {
    close();
    if (way === 'folder') await moveToFolder();
    else if (way === 'install') await installApp();
    else if (!(await requestKeepData())) showToast(ts('privacy.persistDenied'), 'error');
  };
  const steps = way === 'ios' ? around(t('install.iosHow'), 'share') : way === 'android' ? around(t('install.androidHow'), 'menu') : null;
  return (
    <div class="mx-auto w-full max-w-[calc(48rem+2rem)] px-2 pb-2 sm:px-3 md:px-0">
      <section aria-labelledby="keep-note-title" class="panel rise flex gap-3 rounded-2xl p-4">
        <div class="grid size-9 shrink-0 place-items-center rounded-xl bg-warn-soft">
          <Icon name="shield" class="size-5 text-warn" />
        </div>
        <div class="min-w-0 flex-1">
          <h2 id="keep-note-title" class="text-sm font-medium text-ink-strong">
            {t('keep.title')}
          </h2>
          <p class="mt-1 text-xs leading-5 text-muted">{way === 'ios' ? t('install.iosWhy') : t('keep.why')}</p>
          <p class="mt-1 text-xs leading-5 text-muted">
            {steps ? (
              <>
                {steps[0]}
                {way === 'ios' ? <Icon name="share" class="inline size-3.5 align-[-2px] text-ink" /> : <Icon name="more" class="inline size-3.5 rotate-90 align-[-2px] text-ink" />}
                {steps[1]}
              </>
            ) : (
              t(way === 'folder' ? 'keep.folderWhy' : way === 'install' ? 'keep.installWhy' : 'keep.askWhy')
            )}
          </p>
          <div class="mt-3 flex flex-wrap items-center gap-2">
            {!steps && (
              <Button variant="primary" onClick={() => void take()}>
                <Icon name={way === 'folder' ? 'folder' : way === 'install' ? 'install' : 'shield'} />
                {way === 'folder' ? tc('keep.toFolder') : way === 'install' ? t('install.button') : tc('keep.ask')}
              </Button>
            )}
            <Button variant="outline" onClick={() => openSettings('privacy')}>
              {tc('keep.ways')}
            </Button>
            <Button variant="outline" onClick={close}>
              {tc('ui.close')}
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
