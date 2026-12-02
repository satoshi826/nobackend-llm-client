// Screens shown instead of the conversation: empty new chat, first provider, key setup / unlock, passphrase prompt
import { useEffect, useRef, useState } from 'preact/hooks';
import { currentConv, updateConversation } from '../../state/conversations';
import { vaultState } from '../../state/keys';
import { providerById } from '../../state/models';
import { saveSettings } from '../../state/settings';
import { composerFocus, openSettings, type SettingsTab } from '../../state/ui';
import { KeyPanel, VaultSecurityPanel } from '../KeyPanel';
import { AddConnection } from '../AddConnection';
import { newChatEntries, textOf } from '../extensions';
import { touchDevice } from '../device';
import { Button, Icon } from '../ui';
import { t } from './messages';
import { around } from '../messages';

/** A sentence whose {link} is a button that opens a tab of the settings */
export function WithSettingsLink({ text, label, tab }: { text: string; label: string; tab: SettingsTab }) {
  const [before, after] = around(text, 'link');
  return (
    <>
      {before}
      <button type="button" class="underline underline-offset-2" onClick={() => openSettings(tab)}>
        {label}
      </button>
      {after}
    </>
  );
}

export function EmptyState() {
  const temp = !!currentConv.value.temporary;
  return (
    // Only the heading and the text are centred: an entry's dialog, drawn inside, lays out its own text
    <div class="flex flex-1 flex-col items-center justify-center px-6">
      <div class="mb-3 grid size-12 place-items-center rounded-2xl bg-glass-strong">
        <Icon name={temp ? 'ghost' : 'shield'} class="size-6 text-muted" />
      </div>
      <h1 class="text-center text-xl font-semibold">{temp ? t('onb.tempHeading') : t('onb.emptyHeading')}</h1>
      <p class="mt-2 max-w-md text-center text-sm text-muted">
        {temp ? t('onb.tempText') : t('onb.emptyText')}
      </p>
      <Entries />
    </div>
  );
}

/** Ways into what the input box can do that people would not find by themselves, each doing what its own control does */
function Entries() {
  const list = newChatEntries(currentConv.value);
  const row = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  const [open, setOpen] = useState<string | null>(null);
  const shown = list.map((e) => e.id).join();
  useEffect(() => {
    // The entry pressed went with what it did (a mode took the input box over, a folder was chosen), and the focus
    // with it: it goes on to the input box. Asked again while it has not landed (a closed dialog may still hold the
    // page inert); done once it is somewhere else than on the entries or in an entry's dialog
    if (open || !pressed.current) return;
    const at = document.activeElement;
    if (at === document.body && !touchDevice) composerFocus.value++;
    else if (!row.current?.contains(at)) pressed.current = false;
  }, [shown, open]);
  if (!list.length) return null;
  const dialog = list.find((e) => e.id === open);
  return (
    <div ref={row} class="mt-6 flex flex-wrap justify-center gap-2">
      {list.map((e) => (
        <Button
          key={e.id}
          variant="outline"
          onClick={() => {
            pressed.current = true;
            if ('run' in e) e.run();
            else setOpen(e.id);
          }}
        >
          <Icon name={e.icon} class="size-4 text-muted" />
          {textOf(e.label)}
        </Button>
      ))}
      {dialog && 'Dialog' in dialog && <dialog.Dialog onClose={() => setOpen(null)} />}
    </div>
  );
}

/** Screen for adding the first connection (when no connection is on) */
export function ProviderChooser() {
  return (
    <div class="scroll-thin flex-1 overflow-y-auto">
      <div class="mx-auto max-w-lg px-5 py-10">
        <div class="mb-4 grid size-12 place-items-center rounded-2xl bg-glass-strong">
          <Icon name="key" class="size-6 text-muted" />
        </div>
        <h1 class="text-2xl font-semibold">{t('onb.welcome')}</h1>
        <p class="mt-2 text-sm leading-6 text-muted">
          {t('onb.introAny')}
        </p>
        <ol class="mt-5 space-y-2">
          {[t('onb.step1'), t('onb.step2'), t('onb.step3')].map((step, i) => (
            <li key={i} class="flex gap-3 text-sm leading-6">
              <span class="grid size-6 shrink-0 place-items-center rounded-full bg-glass-strong text-xs font-semibold">{i + 1}</span>
              {step}
            </li>
          ))}
        </ol>
        <p class="mt-4 flex gap-2 rounded-lg bg-ok-soft p-3 text-xs leading-5 text-ok">
          <Icon name="shield" class="mt-0.5 size-3.5 shrink-0" />
          {t('onb.keySafety')}
        </p>
        <h2 class="mt-6 mb-2 text-sm font-semibold">{t('onb.chooseProvider')}</h2>
        <AddConnection
          heading={false}
          onAdded={(id) => {
            // A conversation that already uses this provider keeps its model
            if (id !== currentConv.value.providerId) void updateConversation({ providerId: id, modelId: '' });
          }}
        />
        <p class="mt-4 text-xs text-muted">{t('onb.addLater')}</p>
        {/* A first start, or one after the browser cleared the site: the data comes back only from a backup */}
        <p class="mt-2 text-xs text-muted">
          <WithSettingsLink text={t('onb.backup')} label={t('onb.backupLink')} tab="privacy" />
        </p>
      </div>
    </div>
  );
}

/** Prompt to set a passphrase after the first key is saved (skippable) */
export function PassphrasePrompt() {
  const skip = () => void saveSettings({ passphrasePrompted: true });
  return (
    <div class="scroll-thin flex-1 overflow-y-auto">
      <div class="mx-auto max-w-lg px-5 py-10">
        <div class="mb-4 grid size-12 place-items-center rounded-2xl bg-ok-soft">
          <Icon name="lock" class="size-6 text-ok" />
        </div>
        <h1 class="text-2xl font-semibold">{t('onb.passHeading')}</h1>
        <p class="mt-2 text-sm leading-6 text-muted">{t('onb.passText')}</p>
        <ul class="mt-3 list-disc space-y-1 pl-5 text-sm leading-6 text-muted">
          <li>{t('onb.passPoint1')}</li>
          <li>{t('onb.passPoint2')}</li>
          <li>{t('onb.passPoint3')}</li>
        </ul>
        <div class="mt-6">
          <VaultSecurityPanel setup />
        </div>
        <div class="mt-4 flex items-center gap-3">
          <Button variant="outline" onClick={skip}>
            {t('onb.later')}
          </Button>
          <span class="text-xs text-muted">{t('onb.passLaterNote')}</span>
        </div>
      </div>
    </div>
  );
}

/** Screen shown when the selected provider's key is unset or locked */
export function KeySetup({ providerId }: { providerId: string }) {
  const p = providerById(providerId);
  const locked = vaultState.value.locked;
  return (
    <div class="scroll-thin flex-1 overflow-y-auto">
      <div class="mx-auto max-w-lg px-5 py-10">
        <div class="mb-4 grid size-12 place-items-center rounded-2xl bg-glass-strong">
          <Icon name={locked ? 'lock' : 'key'} class="size-6 text-muted" />
        </div>
        {locked ? (
          <>
            <h1 class="text-2xl font-semibold">{t('onb.lockedHeading')}</h1>
            <p class="mt-2 text-sm text-muted">{t('onb.lockedText')}</p>
          </>
        ) : (
          <>
            <h1 class="text-2xl font-semibold">{t('onb.welcome')}</h1>
            <p class="mt-2 text-sm leading-6 text-muted">
              {t('onb.introProvider', { name: p?.name ?? '' })}
            </p>
          </>
        )}
        <div class="mt-6">
          <KeyPanel accountId={providerId} showGuide={!locked} />
        </div>
        {!locked && (
          <p class="mt-4 text-xs text-muted">
            <WithSettingsLink text={t('onb.otherProvider')} label={t('onb.settingsLink')} tab="connections" />
          </p>
        )}
      </div>
    </div>
  );
}

