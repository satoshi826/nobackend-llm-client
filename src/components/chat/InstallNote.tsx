// The offer to install the app, shown once above the input box, where it counts as part of what floats over the list
// (the list makes room for it, so nothing is hidden under it). It comes once a conversation is saved and its answer
// has ended, where the browser may delete the data: the browser does not keep it and offers to install the app
// (Chrome, Edge: the app's Install button), or Safari on iPhone and iPad (no API: how to add the app to the Home
// Screen). Never where the app runs installed (neither applies there), and never again once taken or closed;
// Settings → Privacy offers it all the same
import { conversations } from '../../state/conversations';
import { dataKept, installApp, installPrompt } from '../../state/keep-data';
import { isStreaming } from '../../state/runs';
import { saveSettings, settings } from '../../state/settings';
import { safariClearsData } from '../device';
import { Button, Icon } from '../ui';
import { around, t as tc } from '../messages';
import { t } from './messages';

export function InstallNote() {
  const how = installPrompt.value && dataKept.value === false ? 'prompt' : safariClearsData ? 'ios' : null;
  if (!how || settings.value.installOffered || isStreaming.value || !conversations.value.some((c) => !c.temporary)) return null;
  const close = () => void saveSettings({ installOffered: true });
  const [shareBefore, shareAfter] = around(t('install.iosHow'), 'share');
  return (
    <div class="mx-auto w-full max-w-[calc(48rem+2rem)] px-2 pb-2 sm:px-0">
      <section aria-labelledby="install-note-title" class="panel rise flex gap-3 rounded-2xl p-4">
        <div class="grid size-9 shrink-0 place-items-center rounded-xl bg-glass-strong">
          <Icon name="install" class="size-5 text-muted" />
        </div>
        <div class="min-w-0 flex-1">
          <h2 id="install-note-title" class="text-sm font-medium text-ink-strong">
            {how === 'prompt' ? t('install.title') : t('install.iosTitle')}
          </h2>
          <p class="mt-1 text-xs leading-5 text-muted">{how === 'prompt' ? t('install.why') : t('install.iosWhy')}</p>
          {how === 'ios' && (
            <p class="mt-1 text-xs leading-5 text-muted">
              {shareBefore}
              <Icon name="share" class="inline size-3.5 align-[-2px] text-ink" />
              {shareAfter}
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
