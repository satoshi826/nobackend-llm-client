// Settings: core tabs, tabs registered by features, then privacy & data and about. Tabs in a column beside the page
// from sm up; on phones, a list of the tabs that opens each one as a page of its own, with a back button
import { modal, settingsTab, type SettingsTab } from '../../state/ui';
import { nav, swap } from '../../state/motion';
import { connections } from '../../state/models';
import { warnDataAtRisk } from '../../state/keep-data';
import { APP_BUILD, isDevBuild } from '../../state/version';
import { LANG_NAMES, getLang } from '../../lib/i18n';
import { settingsTabs, textOf, type SettingsTabDef } from '../extensions';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { CautionDot, Icon, Modal, ScrollArea, SideTabs, useMediaQuery, type IconName } from '../ui';
import { Group } from './settings-ui';
import { AppearanceTab } from './AppearanceTab';
import { ChatTab } from './ChatTab';
import { ConnectionsTab } from './ConnectionsTab';
import { PrivacyTab } from './PrivacyTab';
import { AboutTab } from './AboutTab';
import { t } from '../messages';

/** Below Tailwind's sm, where the modal fills the screen */
const PHONE = '(max-width: 639.98px)';

type TabDef = SettingsTabDef & { id: SettingsTab; state?: () => string | null; mark?: () => string | null };
// Labels are functions: they are translated when the tabs render. state: what the phone's list shows at the row's end
const CORE_FIRST: [TabDef, ...TabDef[]] = [
  {
    id: 'connections',
    label: () => t('settings.tabConnections'),
    icon: 'key',
    Component: ConnectionsTab,
    state: () => (connections.value.length ? t('settings.connected', { n: connections.value.length }) : t('settings.notConnected'))
  },
  { id: 'chat', label: () => t('settings.tabChat'), icon: 'chat', Component: ChatTab },
  { id: 'appearance', label: () => t('settings.tabAppearance'), icon: 'palette', Component: AppearanceTab, state: () => LANG_NAMES[getLang()] }
];
const CORE_LAST: TabDef[] = [
  { id: 'privacy', label: () => t('settings.tabPrivacy'), icon: 'shield', Component: PrivacyTab, mark: () => (warnDataAtRisk.value ? t('keep.atRisk') : null) },
  { id: 'about', label: () => t('settings.tabAbout'), icon: 'info', Component: AboutTab, state: () => (isDevBuild ? null : APP_BUILD.version) }
];

export function SettingsModal() {
  const tabs: [TabDef, ...TabDef[]] = [...CORE_FIRST, ...settingsTabs, ...CORE_LAST];
  const phone = useMediaQuery(PHONE);
  const chosen = tabs.find((x) => x.id === settingsTab.value);
  // The tab a phone's page came from: its row takes the focus when the list shows again
  const from = useRef<SettingsTab | null>(null);
  const close = () => (modal.value = null);
  if (phone && !chosen)
    return (
      <Modal title={t('settings.title')} onClose={close} wide fixed bare fullOnPhone>
        <TabList tabs={tabs} focus={from.current} />
      </Modal>
    );
  const tab = chosen ?? tabs[0];
  const Active = tab.Component;
  const page = phone
    ? {
        title: textOf(tab.label),
        backLabel: t('settings.back'),
        onBack: () =>
          nav('back', 'settings', () => {
            from.current = tab.id;
            settingsTab.value = null;
          })
      }
    : undefined;
  return (
    // Fixed size: switching tabs never resizes the dialog
    <Modal title={t('settings.title')} onClose={close} wide fixed bare fullOnPhone page={page}>
      <div class="flex min-h-0 flex-1">
        {!phone && (
          <nav class="w-56 shrink-0 overflow-y-auto border-r border-line p-2">
            <SideTabs
              label={t('settings.title')}
              tabs={tabs.map((x) => ({ id: x.id, label: textOf(x.label), icon: x.icon, mark: x.mark?.() ?? null }))}
              value={tab.id}
              onChange={(id) => {
                // A tab below comes up from below, one above down from above; the tab shown stays as it is
                const by = tabs.findIndex((x) => x.id === id) - tabs.indexOf(tab);
                if (by) swap(by > 0 ? 'down' : 'up', 'settings', () => (settingsTab.value = id));
              }}
            />
          </nav>
        )}
        <Panel key={tab.id} tabpanel={!phone}>
          <Active />
        </Panel>
      </div>
    </Modal>
  );
}

/** Where a tab's page or the list scrolls; it moves as it changes (src/state/motion.ts) */
function Panel({ tabpanel, children }: { tabpanel?: boolean; children: ComponentChildren }) {
  const panel = useRef<HTMLDivElement>(null);
  return (
    <ScrollArea.Provider value={panel}>
      <div ref={panel} role={tabpanel ? 'tabpanel' : undefined} data-reflow-frame class="motion-settings scroll-thin min-h-0 flex-1 overflow-y-auto p-5">
        {children}
      </div>
    </ScrollArea.Provider>
  );
}

/** The phone's first level: every tab as a row that opens its page */
function TabList({ tabs, focus }: { tabs: TabDef[]; focus: SettingsTab | null }) {
  const list = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (focus) list.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(focus)}"]`)?.focus();
  }, [focus]);
  return (
    <Panel>
      <nav ref={list} aria-label={t('settings.title')}>
        <Group>
          {tabs.map((x) => (
            <TabRow key={x.id} id={x.id} label={textOf(x.label)} icon={x.icon} state={x.state?.() ?? null} mark={x.mark?.() ?? null} />
          ))}
        </Group>
      </nav>
    </Panel>
  );
}

function TabRow({ id, label, icon, state, mark }: { id: SettingsTab; label: string; icon: IconName; state: string | null; mark: string | null }) {
  return (
    <button
      type="button"
      data-tab={id}
      aria-describedby={mark ? `row-mark-${id}` : undefined}
      class="flex w-full items-center gap-3 px-4 py-3 text-left text-sm text-ink first:rounded-t-2xl last:rounded-b-2xl hover:bg-glass-strong"
      onClick={() => nav('forward', 'settings', () => (settingsTab.value = id))}
    >
      <Icon name={icon} class="size-4 shrink-0 text-muted" />
      <span class="min-w-0 flex-1">{label}</span>
      {state && <span class="shrink-0 text-muted">{state}</span>}
      {mark && <CautionDot id={`row-mark-${id}`} label={mark} />}
      <Icon name="chevron-right" class="size-4 shrink-0 text-faint" />
    </button>
  );
}
