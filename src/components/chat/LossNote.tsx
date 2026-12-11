// The notice of an emptied database (state/mirror.ts): what happened, the copy kept in localStorage to restore
// (skills, settings) and that conversations and files come back only from a backup; once restored,
// what came back. Above the setup and empty screens, which are what shows once the data is gone; it stays until the
// copy is restored or declined, and declining, which gives the copy up, is confirmed first
import { useState } from 'preact/hooks';
import { formatNumber } from '../../lib/i18n';
import { dataLock } from '../../state/lock';
import { closeLoss, loss, restoreCopy } from '../../state/mirror';
import { showToast } from '../../state/ui';
import { askConfirm } from '../ConfirmDialog';
import { canPickFolder, restoreFromFolder } from '../data-folder';
import { Button, Icon, Spinner } from '../ui';
import { t as tc } from '../messages';
import { WithSettingsLink } from './Onboarding';
import { t } from './messages';
import { messageOf } from '../../lib/parse';

export function LossNote() {
  const [busy, setBusy] = useState(false);
  const l = loss.value;
  if (!l) return null;
  const n = (x: number) => formatNumber(x);
  const list = (items: string[]) => items.join(t('loss.sep'));
  const r = l.restored;
  const copy = l.copy && l.copy.skills + l.copy.settings > 0 ? l.copy : null;
  // An encrypted copy opens with the data key the vault unwraps: the passphrase it was made with, unlocked here
  const canOpen = !copy?.sealed || dataLock.value === 'unlocked';
  const restore = async () => {
    setBusy(true);
    try {
      await restoreCopy();
    } catch (e) {
      setBusy(false);
      showToast(t('loss.failed', { message: messageOf(e) }), 'error');
    }
  };
  const decline = () =>
    void askConfirm({ title: t('loss.declineTitle'), message: t('loss.declineText'), confirmLabel: t('loss.decline'), danger: true }).then((ok) => {
      if (ok) closeLoss();
    });
  return (
    <div class="mx-auto w-full max-w-lg shrink-0 px-5 pt-4">
      <section aria-labelledby="loss-note-title" class="panel rise flex gap-3 rounded-2xl p-4">
        <div class="grid size-9 shrink-0 place-items-center rounded-xl bg-glass-strong">
          <Icon name="history" class="size-5 text-muted" />
        </div>
        <div class="min-w-0 flex-1 space-y-1 text-xs leading-5 text-muted">
          <h2 id="loss-note-title" class="pb-0.5 text-sm font-medium text-ink-strong">
            {r ? t('loss.restoredTitle') : t('loss.title')}
          </h2>
          {r ? (
            <>
              <p>
                <WithSettingsLink text={t('loss.restored', { skills: n(r.skills) })} label={t('onb.backupLink')} tab="privacy" />
              </p>
              {r.partial.length > 0 && <p>{t('loss.partial', { list: list(r.partial.map((p) => t('loss.item', { name: p.name, n: n(p.files) }))) })}</p>}
              {r.skipped.length > 0 && <p>{t('loss.skipped', { list: list(r.skipped) })}</p>}
            </>
          ) : (
            <>
              <p>{t('loss.what', { conversations: n(l.before.conversations), skills: n(l.before.skills), files: n(l.before.files) })}</p>
              <p>{copy ? t('loss.copy', { skills: n(copy.skills) }) : t('loss.noCopy')}</p>
              {canPickFolder && <p>{t('loss.folder')}</p>}
              {copy && !canOpen && (
                <p>
                  <WithSettingsLink text={t('loss.sealed')} label={t('onb.settingsLink')} tab="connections" />
                </p>
              )}
            </>
          )}
          <div class="flex flex-wrap items-center gap-x-3 gap-y-2 pt-2">
            {r ? (
              <Button variant="outline" onClick={closeLoss}>
                {tc('ui.close')}
              </Button>
            ) : (
              <>
                {copy && canOpen && (
                  <Button variant="primary" disabled={busy} onClick={() => void restore()}>
                    {busy ? <Spinner class="size-4" /> : <Icon name="history" />}
                    {t('loss.restore')}
                  </Button>
                )}
                {canPickFolder && (
                  <Button variant={copy && canOpen ? 'outline' : 'primary'} disabled={busy} onClick={() => void restoreFromFolder()}>
                    <Icon name="folder" />
                    {tc('app.restoreFolder')}
                  </Button>
                )}
                <Button variant="outline" disabled={busy} onClick={decline}>
                  {t('loss.decline')}
                </Button>
              </>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
