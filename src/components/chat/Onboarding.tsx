// Screens shown instead of the conversation: empty new chat, first provider, key setup
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { updateConversation } from '../../state/conversations';
import { currentConv } from '../../state/screen/open';
import { providerById } from '../../state/models';
import { composerFocus, openSettings, type SettingsTab } from '../../state/screen/ui';
import { KeyPanel, KeysNotRead, MakeKey } from '../KeyPanel';
import { AddConnection } from '../AddConnection';
import { accountById } from '../../lib/keys/accounts';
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
    <div class="flex flex-1 flex-col items-center justify-center px-6 text-center">
      <div class="mb-3 grid size-12 place-items-center rounded-2xl bg-glass-strong">
        <Icon name={temp ? 'ghost' : 'shield'} class="size-6 text-muted" />
      </div>
      <h1 class="text-xl font-semibold">{temp ? t('onb.tempHeading') : t('onb.emptyHeading')}</h1>
      <p class="mt-2 max-w-md text-sm text-muted">
        {temp ? t('onb.tempText') : t('onb.emptyText')}
      </p>
      <Entries />
    </div>
  );
}

/** Ways into what the input box can do that people would not find by themselves, each doing what its own control does */
function Entries() {
  const list = newChatEntries(currentConv.value);
  const pressed = useRef(false);
  const shown = list.map((e) => e.id).join();
  useLayoutEffect(() => {
    // The entry pressed went with what it did (a mode took the input box over): the focus goes on to the input box
    if (pressed.current && document.activeElement === document.body && !touchDevice) composerFocus.value++;
    pressed.current = false;
  }, [shown]);
  if (!list.length) return null;
  return (
    <div class="mt-6 flex flex-wrap justify-center gap-2">
      {list.map((e) => (
        <Button
          key={e.id}
          variant="outline"
          onClick={() => {
            pressed.current = true;
            e.run();
          }}
        >
          <Icon name={e.icon} class="size-4 text-muted" />
          {textOf(e.label)}
        </Button>
      ))}
    </div>
  );
}

/** Screen for adding the first connection (when no connection is on) */
export function ProviderChooser() {
  const [chosen, setChosen] = useState<string | null>(null);
  // A server on this machine has no key to make: it is started and allows this site instead
  const steps = chosen && accountById(chosen)?.loopback ? [t('onb.step1'), t('onb.localStep2'), t('onb.localStep3')] : [t('onb.step1'), t('onb.step2'), t('onb.step3')];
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
        <div class="mt-4 empty:hidden">
          <KeysNotRead />
        </div>
        <ol class="mt-5 space-y-2">
          {steps.map((step, i) => (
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
          onChoose={setChosen}
          onAdded={(id) => {
            // A conversation that already uses this provider keeps its model
            if (id !== currentConv.value.providerId) void updateConversation({ providerId: id, modelId: '' }, currentConv.value.id);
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

/** Screen shown when the selected provider's key is unset */
export function KeySetup({ providerId }: { providerId: string }) {
  const p = providerById(providerId);
  return (
    <div class="scroll-thin flex-1 overflow-y-auto">
      <div class="mx-auto max-w-lg px-5 py-10">
        <div class="mb-4 grid size-12 place-items-center rounded-2xl bg-glass-strong">
          <Icon name="key" class="size-6 text-muted" />
        </div>
        <h1 class="text-2xl font-semibold">{t('onb.welcome')}</h1>
        <p class="mt-2 text-sm leading-6 text-muted">{t('onb.introProvider', { name: p?.name ?? '' })}</p>
        <div class="mt-6 space-y-3">
          <MakeKey providerId={providerId} />
          <KeyPanel accountId={providerId} />
        </div>
        <p class="mt-4 text-xs text-muted">
          <WithSettingsLink text={t('onb.otherProvider')} label={t('onb.settingsLink')} tab="connections" />
        </p>
      </div>
    </div>
  );
}

