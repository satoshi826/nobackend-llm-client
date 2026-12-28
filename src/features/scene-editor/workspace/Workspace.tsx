// The workspace: what the extensions registered, laid out in fixed places. Icons choose (the tools, the panels, what
// floats over the view); words name what is shown (a pane's heading, sections, rows), the file, the modes, and the one
// main action, Render. The tools float over the middle of the view's left edge, the camera's controls over its top
// right. In a room wider than tall (the window, or the pane it is in) the properties stand beside the view, with a rail
// of panels; in one taller than wide (a phone, a tablet held upright, a narrow pane) they lie under it. A mode's dock
// (the timeline) runs across under the view and the properties, or between the view and the properties under it; in a
// narrow room it is one line. Shortcuts are read here, once, against the registered commands.
import { Fragment, type ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Popover, MenuSeparator } from '../../../components/menu';
import { Button, Chevron, cx, EmptyState, Icon, IconButton, Segmented, Spinner, useMediaQuery } from '../../../components/ui';
import { Divider, PaneHead } from '../../../components/ui/dense';
import { formatNumber } from '../../../lib/i18n';
import type { Editor, Mode, Panel, Pick } from '../core/editor';
import { keyLabel } from '../core/keys';
import { ICONS } from '../icons';
import { t } from '../texts';
import type { PreviewDrawer } from '../viewport/drawer';
import { Viewport } from '../viewport/Viewport';
import { lockGate, Tried, useLock } from './Locked';
import { changesShown, ModelChanges } from './ModelChanges';
import { CommandButton, CommandIcon, CommandIconButton, CommandItem, IconBar, tipOf } from './parts';

/** The size of an element, following it as it changes (the window's until it is drawn) */
function useBoxSize(ref: { current: HTMLElement | null }): { width: number; height: number } {
  const [size, setSize] = useState(() => ({ width: innerWidth, height: innerHeight }));
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize((was) => (was.width === el.clientWidth && was.height === el.clientHeight ? was : { width: el.clientWidth, height: el.clientHeight }));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref]);
  return size;
}

/** Whether a key press is typing in a field, which leaves the editor's keys alone (but saving and the search) */
const typing = (e: KeyboardEvent) => e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
const IN_FIELDS = new Set(['file.save', 'search']);

const ACCEPT: Record<Pick, string> = { open: '.glb,.gltf,.bin,image/*', add: '.glb,.gltf,.bin,image/*', environment: '.hdr' };

/** How long a tapped icon's name stays over the view, in ms */
const NAME_FOR = 1400;

/** The height, in px, under which the panel under the view folds */
const LOW = 400;

export function Workspace({ editor, makeDrawer }: { editor: Editor; makeDrawer: () => PreviewDrawer }) {
  const { store } = editor;
  // Laid out by the room it is given (the whole window, or a pane beside a chat), not by the screen's
  const root = useRef<HTMLDivElement>(null);
  const box = useBoxSize(root);
  // Beside the view in a room wider than tall; under it in one taller than wide
  const side = box.width >= 640 && box.width > box.height;
  // Room for the scene's tree as a pane of its own above the properties, and for a search field in the top bar
  const wide = box.width >= 1024;
  const narrow = box.width < 768;
  // The status bar's keys and clicks mean something only with a mouse
  const fine = useMediaQuery('(pointer: fine)');
  const input = useRef<HTMLInputElement>(null);
  const picking = useRef<Pick>('open');
  const named = useTappedName();
  const gate = lockGate(store);
  useLock(editor, root);

  editor.pick = (what) => {
    if (!store.may()) return;
    picking.current = what;
    const el = input.current;
    if (!el) return;
    el.accept = ACCEPT[what];
    el.multiple = what !== 'environment';
    el.click();
  };

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      // A layer over the workspace (the search, the render, a video's choices) takes its own keys; beside other things (a
      // chat), only a key pressed in the workspace, or with nothing focused once it was last pressed, is its own
      if (e.defaultPrevented || editor.searching.value || editor.rendering.value || editor.filming.value || !ours.current) return;
      const c = editor.commandFor(e);
      if (!c || (typing(e) && !IN_FIELDS.has(c.id))) return;
      e.preventDefault();
      editor.run(c);
    };
    // Whether the last press or focus was in the workspace
    const ours = { current: true };
    const moved = (e: Event) => (ours.current = e.target instanceof Node && !!root.current?.contains(e.target));
    window.addEventListener('keydown', keys);
    window.addEventListener('pointerdown', moved, true);
    window.addEventListener('focusin', moved, true);
    return () => {
      window.removeEventListener('keydown', keys);
      window.removeEventListener('pointerdown', moved, true);
      window.removeEventListener('focusin', moved, true);
    };
  }, [editor]);

  const panes = side && wide ? editor.panels.filter((p) => p.pane) : [];
  const panels = editor.panels.filter((p) => !panes.includes(p));
  const panel = panels.find((p) => p.id === editor.panel.value) ?? panels.find((p) => p.selection) ?? panels[0];
  // A selection made in the view shows a panel of the selection, unless one is shown
  const selected = store.selected.value;
  useEffect(() => {
    const shown = editor.panels.find((p) => p.id === editor.panel.value);
    const first = editor.panels.find((p) => p.selection);
    if (selected && !shown?.selection && first) editor.panel.value = first.id;
  }, [selected, editor]);

  // In a room too low for both (a phone's sheet at half), the view has it: the panel folds, and comes back with the room
  const low = box.height > 0 && box.height < LOW && !side;
  const folded = useRef(false);
  useEffect(() => {
    if (low && editor.dockOpen.peek()) {
      folded.current = true;
      editor.dockOpen.value = false;
    } else if (!low && folded.current) {
      folded.current = false;
      editor.dockOpen.value = true;
    }
  }, [low, editor]);

  const empty = store.scene.value.roots.length === 0;
  const PanelView = panel?.view;
  const mode = editor.modes.find((m) => m.id === editor.mode.value);
  const docked = mode?.docked ? mode : undefined;
  const head = panel && <PaneHead icon={<CommandIcon icon={panel.icon} />} title={panel.title()} detail={panel.selection ? selectionName(editor) : undefined} />;

  return (
    <div
      ref={root}
      class={cx('relative flex h-full flex-col overflow-hidden bg-canvas text-ink', store.locked.value && '[&_[data-edits]_*]:cursor-not-allowed')}
      onPointerDownCapture={(e) => (named.down(e), gate.onPointerDownCapture(e))}
      onClickCapture={(e) => (named.click(e), gate.onClickCapture(e))}
      onKeyDownCapture={gate.onKeyDownCapture}
    >
      <TopBar editor={editor} narrow={narrow} field={side && wide} />
      <Problem editor={editor} />
      <div class="flex min-h-0 flex-1 flex-col">
        <div class="flex min-h-0 flex-1">
          <main class="relative min-h-0 min-w-0 flex-1">
            <Viewport editor={editor} makeDrawer={makeDrawer}>
              {!empty && (
                <nav class="frosted scroll-thin absolute top-1/2 left-2 max-h-[calc(100%-1rem)] -translate-y-1/2 overflow-y-auto rounded-[14px] p-0.5" aria-label={t('tools')}>
                  <Tools editor={editor} vertical />
                </nav>
              )}
              {!empty && <ViewBar editor={editor} />}
              {!empty && !fine && <TouchHint editor={editor} />}
              <ModelChanges editor={editor} />
              {empty && <Welcome editor={editor} />}
              {named.text && <TappedName key={named.key} text={named.text} />}
            </Viewport>
          </main>
          {side && (
            <Dock editor={editor} panels={panels} panel={panel} panes={panes} head={head}>
              {PanelView && <PanelView editor={editor} />}
            </Dock>
          )}
        </div>
        {docked && (narrow && !side ? <Strip editor={editor} /> : <BottomDock editor={editor} mode={docked} />)}
        {!side && (
          <Sheet editor={editor} panels={panels} panel={panel} head={head} room={box.height}>
            {PanelView && <PanelView editor={editor} />}
          </Sheet>
        )}
      </div>
      {fine && <StatusBar editor={editor} />}
      <Tried editor={editor} />
      <input
        ref={input}
        type="file"
        class="hidden"
        onChange={(e) => {
          const list = [...(e.currentTarget.files ?? [])];
          e.currentTarget.value = '';
          const [first] = list;
          if (!first) return;
          const what = picking.current;
          void (what === 'open' ? store.open(list) : what === 'add' ? store.add(list) : store.loadEnvironment(first));
        }}
      />
    </div>
  );
}

/** What is selected in words: the active object's name, and how many more there are */
function selectionName(editor: Editor): string | undefined {
  const { ids, active } = editor.store.selection.value;
  const name = active ? editor.store.scene.value.objects[active]?.name : undefined;
  if (name === undefined) return undefined;
  return ids.length > 1 ? t('selection.more', { name, n: formatNumber(ids.length - 1) }) : name;
}

/**
 * A finger has no tooltip: a tapped control that shows an icon alone says its name over the view for a moment. Read
 * from the control's accessible name, so every icon-only control does it without code of its own.
 */
function useTappedName() {
  const [shown, setShown] = useState<{ text: string; key: number } | null>(null);
  const touch = useRef(false);
  return {
    text: shown?.text,
    key: shown?.key,
    down: (e: PointerEvent) => (touch.current = e.pointerType === 'touch'),
    click: (e: MouseEvent) => {
      if (!touch.current || !(e.target instanceof Element)) return;
      const control = e.target.closest('button[aria-label]');
      const text = control?.getAttribute('aria-label');
      if (control && text && !control.textContent?.trim()) setShown((was) => ({ text, key: (was?.key ?? 0) + 1 }));
    }
  };
}

function TappedName({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [gone, setGone] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const frames = still ? [{ opacity: 1 }, { opacity: 1 }] : [{ opacity: 0 }, { opacity: 1, offset: 0.1 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }];
    const run = el.animate(frames, { duration: NAME_FOR, fill: 'forwards' });
    run.onfinish = () => setGone(true);
    return () => run.cancel();
  }, []);
  if (gone) return null;
  // The control already has this name for screen readers; this is for the eyes
  return (
    <p ref={ref} aria-hidden="true" class="frosted pointer-events-none absolute top-2 left-1/2 max-w-[60%] -translate-x-1/2 truncate rounded-full px-3 py-1.5 text-xs font-medium text-ink-strong">
      {text}
    </p>
  );
}

function TopBar({ editor, narrow, field }: { editor: Editor; narrow: boolean; field: boolean }) {
  const { store } = editor;
  const [menu, setMenu] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const search = editor.command('search');
  const video = editor.command('anim.video');
  const render = editor.command('render');
  const menuItems = editor.commands.filter((c) => c.menu === 'file' && editor.can(c));
  const adds = editor.commands.filter((c) => c.menu === 'add' && editor.can(c));
  return (
    <header class="flex h-10 shrink-0 items-center gap-1 border-b border-line px-1.5 pointer-coarse:h-12">
      <div ref={anchor}>
        <IconButton size="dense" label={t('menu')} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
          <Icon name="menu" />
        </IconButton>
        {menu && (
          <Popover anchor={anchor.current} onClose={() => setMenu(false)} placement="bottom-start" label={t('menu')} class="w-64">
            {menuItems.map((c) => (
              <CommandItem key={c.id} editor={editor} command={c} onDone={() => setMenu(false)} />
            ))}
            <MenuSeparator />
            {adds.map((c) => (
              <CommandItem key={c.id} editor={editor} command={c} onDone={() => setMenu(false)} />
            ))}
          </Popover>
        )}
      </div>
      {/* On a phone the mode takes the file name's place */}
      {narrow && editor.modes.length > 1 ? <ModeMenu editor={editor} /> : <h1 class="min-w-0 truncate px-1 text-[13px] font-semibold text-ink-strong">{store.scene.value.roots.length ? store.fileName.value : t('title')}</h1>}
      {!narrow && editor.modes.length > 1 && (
        <Segmented size="sm" class="ml-1 shrink-0" label={t('modes')} items={editor.modes.map((m) => ({ id: m.id, label: m.title() }))} value={editor.mode.value} onChange={(id) => void editor.open(id)} />
      )}
      {store.busy.value && <Spinner />}
      {search &&
        (field ? (
          <button
            type="button"
            class="mx-auto flex h-7 w-full max-w-80 items-center gap-2 rounded-[10px] border border-line bg-sunken px-2.5 text-[13px] text-faint transition-colors duration-200 hover:border-line-strong"
            onClick={() => editor.run(search)}
          >
            <Icon name="search" class="size-3.5" />
            <span class="flex-1 text-left">{t('search.placeholder')}</span>
            <kbd class="font-sans text-[11px]">{keyLabel(search.keys?.[0] ?? '')}</kbd>
          </button>
        ) : (
          <CommandIconButton editor={editor} id="search" class="ml-auto" />
        ))}
      <CommandIconButton editor={editor} id="edit.undo" />
      <CommandIconButton editor={editor} id="edit.redo" />
      {video && editor.can(video) && (editor.mode.value === 'animation' || store.scene.value.animation.clips.length > 0) && (
        <Button size="dense" variant="outline" class="ml-1" title={tipOf(video)} aria-label={narrow ? video.title() : undefined} onClick={() => editor.run(video)}>
          <CommandIcon icon={video.icon} class="size-4" />
          {!narrow && video.title()}
        </Button>
      )}
      {render && editor.host.renderer && (
        <Button size="dense" variant="primary" class="ml-1" disabled={!editor.can(render)} title={tipOf(render)} aria-label={narrow ? render.title() : undefined} onClick={() => editor.run(render)}>
          <CommandIcon icon={render.icon} class="size-4" />
          {!narrow && render.title()}
        </Button>
      )}
    </header>
  );
}

/** On a phone: the mode open, as a button that lists the others */
function ModeMenu({ editor }: { editor: Editor }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const mode = editor.modes.find((m) => m.id === editor.mode.value);
  return (
    <div ref={anchor} class="shrink-0">
      <Button size="dense" variant="outline" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span class="truncate">{mode?.title()}</span>
        <Chevron open={open} class="size-3.5 shrink-0 text-faint" />
      </Button>
      {open && (
        <Popover anchor={anchor.current} onClose={() => setOpen(false)} placement="bottom-start" label={t('modes')} class="w-56">
          {editor.modes.map((m) => {
            const c = editor.command(`mode.${m.id}`);
            return c ? <CommandItem key={m.id} editor={editor} command={c} onDone={() => setOpen(false)} /> : null;
          })}
        </Popover>
      )}
    </div>
  );
}

/** Under the view, across the workspace: the open mode's dock (its room is there while it loads), its height dragged at its top edge */
function BottomDock({ editor, mode }: { editor: Editor; mode: Mode }) {
  const [height, setHeight] = useState(200);
  const View = editor.views.value.get(mode.id)?.dock;
  return (
    <>
      <Divider label={t('resize.pane', { name: mode.title() })} orientation="horizontal" value={height} min={96} max={Math.round(innerHeight * 0.6)} grows="up" onChange={setHeight} />
      <section class="flex shrink-0 flex-col border-t border-line bg-canvas" style={{ height: `${height}px` }} aria-label={mode.title()}>
        {View && <View editor={editor} />}
      </section>
    </>
  );
}

/** On a phone, between the view and the properties: the open mode's dock in one line */
function Strip({ editor }: { editor: Editor }) {
  const View = editor.view?.strip;
  return <div class="flex h-11 shrink-0 items-center border-t border-line bg-canvas px-1.5 pointer-coarse:h-12">{View && <View editor={editor} />}</div>;
}

/** The tools (one chosen), then adding and framing */
function Tools({ editor, vertical }: { editor: Editor; vertical?: boolean }) {
  const [adding, setAdding] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const adds = editor.commands.filter((c) => c.menu === 'add' && editor.can(c));
  const items = editor.tools.map((tool) => {
    const c = editor.command(`tool.${tool.id}`);
    return { id: tool.id, label: tool.title(), icon: tool.icon, tip: c && tipOf(c) };
  });
  return (
    <div class={cx('flex items-center gap-0.5', vertical && 'flex-col')}>
      <IconBar items={items} current={editor.store.tool.value} onPick={(id) => (editor.store.tool.value = id)} label={t('tools')} vertical={vertical} />
      <span aria-hidden="true" class={vertical ? 'my-1 h-px w-5 bg-line' : 'mx-1 h-5 w-px bg-line'} />
      <div ref={anchor}>
        <IconButton size="dense" label={t('add')} aria-haspopup="menu" aria-expanded={adding} class="text-muted hover:text-ink" onClick={() => setAdding(!adding)}>
          <Icon name="plus" />
        </IconButton>
        {adding && (
          <Popover anchor={anchor.current} onClose={() => setAdding(false)} placement="bottom-start" label={t('add')} class="w-56">
            {adds.map((c) => (
              <CommandItem key={c.id} editor={editor} command={c} onDone={() => setAdding(false)} />
            ))}
          </Popover>
        )}
      </div>
      <CommandIconButton editor={editor} id="view.frame" class="text-muted hover:text-ink" />
    </div>
  );
}

/** Over the view, at its top right: pointing at what is selected in the chat; looking through the shot's camera, and setting that camera to the view */
function ViewBar({ editor }: { editor: Editor }) {
  const point = editor.command('chat.point');
  return (
    <div class="absolute top-2 right-2 flex gap-1.5">
      {point && editor.can(point) && (
        <div class="fade-in frosted rounded-[14px] p-0.5">
          <CommandButton editor={editor} id="chat.point" variant="ghost" />
        </div>
      )}
      <div class="frosted flex gap-0.5 rounded-[14px] p-0.5">
        <CommandIconButton editor={editor} id="view.through" />
        {!editor.store.through.value && <CommandIconButton editor={editor} id="camera.toView" />}
      </div>
    </div>
  );
}

/** On a touch screen, over the view's foot: what a finger does with the tool chosen (its own words name it) */
function TouchHint({ editor }: { editor: Editor }) {
  const { store } = editor;
  // The bar of what the model changed takes its place
  if (store.pickingFocus.value || changesShown(store)) return null;
  const tool = editor.tool(store.tool.value);
  const [hint] = tool?.hints(true) ?? [];
  if (!tool || !hint) return null;
  return (
    <p class="frosted pointer-events-none absolute bottom-2 left-2 max-w-[calc(100%-1rem)] truncate rounded-full px-3 py-1 text-xs text-muted">
      {hint.press}
      {t('hint.colon')}
      <span class="font-medium text-ink-strong">{hint.does}</span>
    </p>
  );
}

/** What an empty scene shows over the view */
function Welcome({ editor }: { editor: Editor }) {
  return (
    <div class="pointer-events-none absolute inset-0 grid place-items-center p-6">
      <div class="frosted pointer-events-auto max-w-sm rounded-[22px] p-6 text-center">
        <EmptyState icon="files">{t('empty')}</EmptyState>
        <div class="flex flex-wrap justify-center gap-2">
          <CommandButton editor={editor} id="file.open" variant="primary" />
          <CommandButton editor={editor} id="add.sphere" />
        </div>
      </div>
    </div>
  );
}

/** A file that could not be read or written, in the app's words, its own message under them */
function Problem({ editor }: { editor: Editor }) {
  const error = editor.store.error.value;
  if (!error) return null;
  return (
    <div role="alert" class="flex items-start gap-3 border-b border-danger/40 bg-danger-soft px-3 py-2 text-[13px] text-danger">
      <div class="min-w-0 flex-1">
        <p>{t(error.when === 'save' ? 'error.save' : 'error.load')}</p>
        <p class="mt-0.5 font-mono text-xs break-words opacity-80">{error.message}</p>
      </div>
      <IconButton size="dense" label={t('close')} onClick={() => (editor.store.error.value = null)}>
        <Icon name="x" />
      </IconButton>
    </div>
  );
}

/**
 * Folding a pane as a reflow: it moves out of sight by transform, and only then gives its room back (`out`), so the
 * view resizes once. Unfolding gives the room at once and moves the pane in.
 */
function useFold(open: boolean) {
  const [out, setOut] = useState(!open);
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) {
      setOut(false);
      // Drawn moved out first, then moved in
      requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)));
    } else {
      setShown(false);
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) setOut(true);
    }
  }, [open]);
  return { out, shown, end: (e: TransitionEvent) => e.target === e.currentTarget && !open && setOut(true) };
}

const MOVES = 'transition-[translate,opacity] duration-(--reflow) ease-(--ease-out) motion-reduce:transition-none';

const railItems = (panels: Panel[]) => panels.map((p) => ({ id: p.id, label: p.title(), icon: p.icon }));

function pick(editor: Editor, id: string) {
  editor.panel.value = id;
  editor.dockOpen.value = true;
}

/** The fold button of the properties: what it does in its name, its arrow pointing the way the pane goes */
function FoldButton({ editor, way }: { editor: Editor; way: 'right' | 'down' }) {
  const open = editor.dockOpen.value;
  const turn = way === 'right' ? (open ? '' : 'rotate-180') : open ? 'rotate-90' : '-rotate-90';
  return (
    <IconButton size="dense" label={t(open ? 'dock.fold' : 'dock.unfold')} class="text-muted hover:text-ink" onClick={() => (editor.dockOpen.value = !open)}>
      <CommandIcon icon={ICONS.fold} class={cx('size-4 transition-transform duration-300', turn)} />
    </IconButton>
  );
}

/** Beside the view: the panes (the scene's tree), the panel shown, and the rail at the right edge that picks it */
function Dock({ editor, panels, panel, panes, head, children }: { editor: Editor; panels: Panel[]; panel: Panel | undefined; panes: Panel[]; head: ComponentChildren; children: ComponentChildren }) {
  const [width, setWidth] = useState(320);
  const [paneHeight, setPaneHeight] = useState(200);
  const open = editor.dockOpen.value;
  const fold = useFold(open);
  return (
    <>
      {!fold.out && <Divider label={t('resize.dock')} orientation="vertical" value={width} min={260} max={560} grows="left" onChange={setWidth} />}
      <aside class="flex shrink-0" aria-label={t('properties')}>
        {!fold.out && (
          <div class={cx('flex min-h-0 flex-col', MOVES, !fold.shown && 'translate-x-full opacity-0')} style={{ width: `${width}px` }} onTransitionEnd={fold.end}>
            {panes.map((p) => (
              <Fragment key={p.id}>
                <section class="flex min-h-0 flex-col" style={{ height: `${paneHeight}px` }} aria-label={p.title()}>
                  <PaneHead icon={<CommandIcon icon={p.icon} />} title={p.title()} />
                  <div class="scroll-thin min-h-0 flex-1 overflow-y-auto focus-visible:-outline-offset-2" tabIndex={0} role="group" aria-label={p.title()}>
                    <p.view editor={editor} />
                  </div>
                </section>
                <Divider label={t('resize.pane', { name: p.title() })} orientation="horizontal" value={paneHeight} min={96} max={520} grows="down" onChange={setPaneHeight} />
              </Fragment>
            ))}
            <section class="flex min-h-0 flex-1 flex-col" aria-label={panel?.title()}>
              {head}
              <div class="scroll-thin min-h-0 flex-1 overflow-y-auto focus-visible:-outline-offset-2" tabIndex={0} role="group" aria-label={panel?.title()}>
                {children}
              </div>
            </section>
          </div>
        )}
        <nav class="relative z-10 flex w-11 flex-col items-center border-l border-line bg-canvas py-1.5" aria-label={t('panels')}>
          <IconBar items={railItems(panels)} current={open ? (panel?.id ?? null) : null} onPick={(id) => pick(editor, id)} label={t('panels')} vertical />
          <div class="mt-auto">
            <FoldButton editor={editor} way="right" />
          </div>
        </nav>
      </aside>
    </>
  );
}

/** Under the view: the panels' icons, then the panel shown, its height dragged at its top edge */
function Sheet({ editor, panels, panel, head, room, children }: { editor: Editor; panels: Panel[]; panel: Panel | undefined; head: ComponentChildren; room: number; children: ComponentChildren }) {
  // A part of the room until the user sets it
  const [dragged, setHeight] = useState<number | null>(null);
  const height = dragged ?? Math.round(room * 0.4);
  const open = editor.dockOpen.value;
  const fold = useFold(open);
  return (
    <section class="relative flex shrink-0 flex-col border-t border-line bg-canvas" aria-label={t('properties')}>
      {!fold.out && <Divider label={t('resize.dock')} orientation="horizontal" value={height} min={140} max={Math.round(room * 0.75)} grows="up" onChange={setHeight} />}
      <nav class="flex h-11 shrink-0 items-center gap-1 px-1.5 pointer-coarse:h-13" aria-label={t('panels')}>
        <IconBar items={railItems(panels)} current={open ? (panel?.id ?? null) : null} onPick={(id) => pick(editor, id)} label={t('panels')} class="min-w-0 flex-1 overflow-x-auto" />
        <FoldButton editor={editor} way="down" />
      </nav>
      {!fold.out && (
        <div class={cx('flex min-h-0 flex-col border-t border-line', MOVES, !fold.shown && 'translate-y-full opacity-0')} style={{ height: `${height}px` }} onTransitionEnd={fold.end}>
          {head}
          <div class="scroll-thin min-h-0 flex-1 overflow-y-auto focus-visible:-outline-offset-2" tabIndex={0} role="group" aria-label={panel?.title()}>
                {children}
              </div>
        </div>
      )}
    </section>
  );
}

/** At the bottom, with a mouse: what to press now and what it does, and what is selected */
function StatusBar({ editor }: { editor: Editor }) {
  const { store } = editor;
  const tool = editor.tool(store.tool.value);
  const hints = store.pickingFocus.value
    ? [
        { press: t('press.click'), does: t('hint.focus') },
        { press: 'Esc', does: t('hint.stop') }
      ]
    : (tool?.hints(false) ?? []);
  const selected = selectionName(editor);
  return (
    <footer class="flex h-6 shrink-0 items-center gap-4 overflow-hidden border-t border-line px-2.5 text-[11px] whitespace-nowrap text-faint">
      {hints.map((h) => (
        <span key={h.does}>
          <kbd class="mr-1 rounded border border-line px-1 font-sans">{h.press}</kbd>
          {h.does}
        </span>
      ))}
      {selected && <span class="ml-auto truncate text-muted">{selected}</span>}
    </footer>
  );
}
