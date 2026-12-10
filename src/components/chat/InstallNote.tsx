// The offer to install the app, shown above the input box, where it counts as part of what floats over the list (the
// list makes room for it, so nothing is hidden under it). It comes once a conversation is saved and its answer has
// ended, where the browser may delete the data: the browser does not keep it and offers to install the app (Chrome,
// Edge: the app's Install button), Chrome on Android does not keep it without offering (how to install it from its
// menu), or Safari on iPhone and iPad (no API: how to add the app to the Home Screen). Never where the app runs
// installed (none of these applies there). Taken or closed, it comes back a week later while the data is still not
// kept; Settings → Privacy offers it all the time
import { conversations } from '../../state/conversations';
import { dataKept, installApp, installPrompt, WEEK } from '../../state/keep-data';
import { isStreaming } from '../../state/runs';
import { saveSettings, settings } from '../../state/settings';
import { androidChromeTab, safariClearsData } from '../device';
import { Button, Icon } from '../ui';
import { around, t as tc } from '../messages';
import { t } from './messages';

export function InstallNote() {
  const notKept = dataKept.value === false;
  const how = installPrompt.value && notKept ? 'prompt' : safariClearsData ? 'ios' : androidChromeTab && notKept ? 'android' : null;
  const last = settings.value.installNoteAt;
  if (!how || (last && Date.now() - last < WEEK) || isStreaming.value || !conversations.value.some((c) => !c.temporary)) return null;
  const close = () => void saveSettings({ installNoteAt: Date.now() });
  const [before, after] = how === 'ios' ? around(t('install.iosHow'), 'share') : around(t('install.androidHow'), 'menu');
  return (
    <div class="mx-auto w-full max-w-[calc(48rem+2rem)] px-2 pb-2 sm:px-0">
      <section aria-labelledby="install-note-title" class="panel rise flex gap-3 rounded-2xl p-4">
        <div class="grid size-9 shrink-0 place-items-center rounded-xl bg-glass-strong">
          <Icon name="install" class="size-5 text-muted" />
        </div>
        <div class="min-w-0 flex-1">
          <h2 id="install-note-title" class="text-sm font-medium text-ink-strong">
            {how === 'ios' ? t('install.iosTitle') : t('install.title')}
          </h2>
          <p class="mt-1 text-xs leading-5 text-muted">{how === 'ios' ? t('install.iosWhy') : t('install.why')}</p>
          {how !== 'prompt' && (
            <p class="mt-1 text-xs leading-5 text-muted">
              {before}
              {how === 'ios' ? <Icon name="share" class="inline size-3.5 align-[-2px] text-ink" /> : <Icon name="more" class="inline size-3.5 rotate-90 align-[-2px] text-ink" />}
              {after}
            </p>
          )}
          <div class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            {how === 'prompt' && (
              <Button variant="primary" onClick={() => void installApp()}>
                <Icon name="install" />
                {t('install.button')}
              </Button>
            )}
            <Button variant="outline" onClick={close}>
              {tc('ui.close')}
            </Button>
            {how === 'prompt' && <span class="text-xs text-muted">{t('install.later')}</span>}
          </div>
        </div>
      </section>
    </div>
  );
}
