import { messageOf } from './lib/parse';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { dataStopped, ready, restoreHeldData, startFailed, startSlow } from './state/screen/app';
import { tabState, takeOver } from './state/tab';
import { pickedFolder, restoreFolderCopy } from './state/folder-copy';
import { backupFolder } from './state/folder-backup';
import { backgroundImage, backgroundOf, GLOW_PRESETS, loadBackgroundImage } from './state/background';
import { settings, uiLang } from './state/settings';
import { modal, layoutWidth, mainView, pane } from './state/screen/ui';
import { dataWork, toast } from './state/toast';
import { Sidebar } from './components/Sidebar';
import { ChatView } from './components/chat/ChatView';
import { lazyComponent } from './components/lazy';
import { ModelPickerPlaceholder, SettingsPlaceholder } from './components/placeholders';
import { FetchDialog, PageFetcher } from './components/FetchDialog';
import { SANDBOX_REFETCH } from './lib/fetcher/config';
import { Button, cx, Icon, Spinner } from './components/ui';
import { ConfirmDialog } from './components/ConfirmDialog';
import { mainViews } from './components/extensions';
import { Preview } from './components/preview/Preview';
import { markdownSettled } from './components/Markdown';
import { t } from './components/messages';

// Screens that are not on the first screen load their code when first opened (components/lazy.tsx)
const closeModal = () => (modal.value = null);
const ModelPicker = lazyComponent(() => import('./components/ModelPicker').then((m) => m.ModelPicker), { placeholder: ModelPickerPlaceholder, overlay: true, onDismiss: closeModal });
const SettingsModal = lazyComponent(() => import('./components/settings/SettingsModal').then((m) => m.SettingsModal), { placeholder: SettingsPlaceholder, overlay: true, onDismiss: closeModal });

/**
 * The chat, or a screen a feature registered (e.g. the Files tab). Another screen chosen is drawn once the press has shown
 * (the sidebar's choice is painted first), and the one before stays until then: a screen of many entries can take
 * longer to draw than a press may wait to show (docs/design-system.md "Feedback")
 */
/** The pane beside the chat while its code loads: a panel of its width (components/preview/Pane.tsx) */
function PanePlaceholder() {
  return <div class="glass min-w-[320px] shrink rounded-[22px]" style={{ flexBasis: `${settings.value.paneWidth}px` }} />;
}

/** The pane beside the chat on wide screens (on a phone it is a sheet in the chat: ChatView); its code loads as it first opens */
const SidePane = lazyComponent(() => import('./components/preview/Pane').then((m) => m.SidePane), { placeholder: PanePlaceholder });

function MainArea() {
  const chosen = mainView.value;
  const [v, setDrawn] = useState(chosen);
  // A passive effect: it runs after the next paint. The same screen chosen again keeps the one drawn
  useEffect(() => setDrawn((d) => (d.kind === chosen.kind ? d : chosen)), [chosen]);
  const view = v.kind !== 'chat' ? mainViews.find((x) => x.kind === v.kind) : undefined;
  return view ? <view.Component /> : <ChatView />;
}

/** The page background behind the glass (Settings → 表示): moving light, a solid colour or the user's picture */
function SkyGlow() {
  const bg = backgroundOf();
  useEffect(() => {
    if (bg.kind === 'image') void loadBackgroundImage();
  }, [bg.kind]);
  // The drift speed changes the running animations' rate, so the light keeps its place (changing the
  // duration instead would make it jump). 0 holds it where it is
  const glow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    for (const a of glow.current?.getAnimations({ subtree: true }) ?? []) a.playbackRate = bg.speed;
  }, [bg.speed, bg.kind]);
  if (bg.kind === 'solid') return <div class="sky-glow" aria-hidden="true" style={{ background: bg.color }} />;
  if (bg.kind === 'image' && backgroundImage.value)
    return (
      <div class="sky-glow" aria-hidden="true" style={{ background: `center / cover no-repeat url("${backgroundImage.value}")` }}>
        <div class="absolute inset-0" style={{ background: `color-mix(in srgb, var(--bg) ${Math.round(bg.dim * 100)}%, transparent)` }} />
      </div>
    );
  const p = GLOW_PRESETS[bg.preset] ?? GLOW_PRESETS.moonlight;
  const vars: Record<string, string> = {
    '--glow-1': p.colors[0],
    '--glow-2': p.colors[1],
    '--glow-3': p.colors[2],
    '--glow-o1': String(p.opacity[0]),
    '--glow-o2': String(p.opacity[1]),
    '--glow-o3': String(p.opacity[2])
  };
  return (
    <div ref={glow} class="sky-glow" aria-hidden="true" style={vars}>
      <span />
      <span />
      <span />
    </div>
  );
}

// Small components of their own for state that changes often (toasts, modals, data work), so a change
// re-renders only them, not the sidebar and the conversation
function DataWork() {
  if (!dataWork.value) return null;
  return (
    <div class="backdrop fixed inset-0 z-[60] grid place-items-center text-sm" role="status" aria-live="polite">
      <div class="panel rise flex items-center gap-2 rounded-2xl px-4 py-3">
        <Spinner class="size-4" />
        {dataWork.value}
      </div>
    </div>
  );
}

function Modals() {
  const m = modal.value;
  return m === 'models' ? <ModelPicker /> : m === 'settings' ? <SettingsModal /> : null;
}

function Toast() {
  const toastNow = toast.value;
  if (!toastNow) return null;
  return (
    <div
      data-live
      role={toastNow.kind === 'error' ? 'alert' : 'status'}
      class={cx(
        'panel rise fixed bottom-28 left-1/2 z-[80] w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-2xl px-4 py-2.5 text-sm',
        toastNow.kind === 'error' ? 'text-danger' : 'text-ink-strong'
      )}
    >
      {toastNow.text}
    </div>
  );
}

/** A screen in place of the app, when this tab cannot use its data: what happened, and the way on */
function Stopped({ title, text, children }: { title: string; text: string; children: ComponentChildren }) {
  return (
    <div class="relative isolate grid h-full place-items-center px-6">
      <SkyGlow />
      <div class="w-full max-w-md text-center">
        <h1 class="text-lg font-semibold text-ink-strong">{title}</h1>
        <p class="mt-2 text-sm text-muted">{text}</p>
        {children}
      </div>
    </div>
  );
}

const reloadButton = () => (
  <Button variant="primary" class="mt-4" onClick={() => location.reload()}>
    <Icon name="refresh" />
    {t('app.reload')}
  </Button>
);

/**
 * The browser deleted the data while the app was open: the copy in the folder the files are kept in, or backed up
 * to, can come back (and, when that fails, what the page still holds), or none of it
 */
function Cleared() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const backup = pickedFolder() ? null : backupFolder.peek()?.folder;
  const folder = pickedFolder() ?? backup ?? null;
  const run = (restore: () => Promise<void>) => {
    setBusy(true);
    restore().catch((e: unknown) => {
      setBusy(false);
      setFailed(t('app.restoreHeldFailed', { message: messageOf(e) }));
    });
  };
  return (
    <Stopped title={t('app.clearedTitle')} text={folder ? t(backup ? 'app.clearedBackupText' : 'app.clearedFolderText', { folder: folder.name }) : t('app.clearedText')}>
      {failed && <p role="alert" class="mt-3 text-sm text-danger">{failed}</p>}
      <div class="flex flex-wrap justify-center gap-2">
        {folder && (
          <Button variant="primary" class="mt-4" disabled={busy} onClick={() => run(() => restoreFolderCopy(folder, { held: true }))}>
            <Icon name="folder" />
            {t('app.restoreFolder')}
          </Button>
        )}
        {(!folder || failed) && (
          <Button variant={folder ? 'outline' : 'primary'} class="mt-4" disabled={busy} onClick={() => run(restoreHeldData)}>
            <Icon name="history" />
            {t('app.restoreHeld')}
          </Button>
        )}
        <Button variant="outline" class="mt-4" disabled={busy} onClick={() => location.reload()}>
          {t('app.startEmpty')}
        </Button>
      </div>
    </Stopped>
  );
}

/** Another tab uses the data (waiting), or took it over (left): the user can use the app here instead */
function OtherTab({ left }: { left: boolean }) {
  return (
    <Stopped title={t(left ? 'app.leftTitle' : 'app.otherTabTitle')} text={t(left ? 'app.leftText' : 'app.otherTabText')}>
      <Button variant="primary" class="mt-4" onClick={takeOver}>
        <Icon name="swap" />
        {t('app.useHere')}
      </Button>
    </Stopped>
  );
}

/** Starting failed: why, a reload, and the diagnostics to report it with */
function StartFailed({ message }: { message: string }) {
  const [copied, setCopied] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const copy = async () => {
    // Loaded only here: the first screen never shows it
    const s = await (await import('./state/diagnostics')).diagnosticsText();
    try {
      await navigator.clipboard.writeText(s);
      setCopied(true);
    } catch {
      // No clipboard (e.g. not allowed): the text is shown to select by hand
      setText(s);
    }
  };
  return (
    <Stopped title={t('app.startFailedTitle')} text={t('app.startFailedText')}>
      <p class="mt-3 rounded-lg bg-sunken px-3 py-2 text-left font-mono text-xs break-words text-ink">{message}</p>
      <div class="flex flex-wrap justify-center gap-2">
        {reloadButton()}
        <Button variant="outline" class="mt-4" onClick={() => void copy()}>
          <Icon name="copy" />
          {t('diag.copy')}
        </Button>
      </div>
      {copied && (
        <p role="status" class="mt-3 text-xs text-muted">
          {t('diag.copied')}
        </p>
      )}
      {text !== null && <textarea readOnly class="mt-3 h-48 w-full rounded-lg bg-sunken p-3 font-mono text-xs text-ink" value={text} />}
    </Stopped>
  );
}

/** What the loading screen says of a step that takes long */
const LOADING = { updating: 'app.loadingUpdating', moving: 'app.loadingMoving', held: 'app.loadingHeld' } as const;

export function App() {
  // Reading the language here re-renders the whole tree when it changes (messages are read during render)
  void uiLang.value;
  // Another tab upgraded the app's data, or the browser deleted it: this tab stopped using it, so a reload goes on with
  // what is stored now
  if (dataStopped.value === 'cleared') return <Cleared />;
  if (dataStopped.value)
    return (
      <Stopped title={t('app.replacedTitle')} text={t('app.replacedText')}>
        {reloadButton()}
      </Stopped>
    );
  if (tabState.value !== 'active') return <OtherTab left={tabState.value === 'left'} />;
  if (startFailed.value !== null) return <StartFailed message={startFailed.value} />;
  // The Markdown renderer too, so answers never show before they can be rendered (components/Markdown.tsx)
  if (!ready.value || !markdownSettled.value) {
    const why = startSlow.value;
    return (
      <div role="status" class="grid h-full place-content-center justify-items-center gap-2 p-6 text-center text-sm text-muted">
        <p>{t('app.loading')}</p>
        {why && <p class="max-w-sm">{t(LOADING[why])}</p>}
      </div>
    );
  }
  // contain-layout: a part moved past the window's edge (state/screen/motion.ts moves them by translate alone) is only drawn
  // there, not laid out: the page has nothing to scroll to, so no scrollbar comes and goes with the motion
  return (
    <div class="relative isolate flex h-full contain-layout pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] md:gap-3 md:py-3 md:pr-[max(0.75rem,env(safe-area-inset-right))] md:pl-[max(0.75rem,env(safe-area-inset-left))]">
      <SkyGlow />
      <DataWork />
      <Sidebar />
      <MainArea />
      {pane.value && layoutWidth.value !== 'phone' && mainView.value.kind === 'chat' && <SidePane />}
      <Modals />
      <Preview />
      <FetchDialog />
      {SANDBOX_REFETCH && <PageFetcher />}
      <ConfirmDialog />
      <Toast />
    </div>
  );
}
