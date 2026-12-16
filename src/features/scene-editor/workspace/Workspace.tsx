// The workspace: what the extensions registered, laid out in fixed places. A bar on top (menu, file, search, undo,
// Render), the tools on the left, the view, the properties at the right (the scene's tree above them on a wide
// screen) with the rail that picks a panel, and the status bar. On a phone: the view, a row of tools and a sheet of
// panels under it. Shortcuts are read here, once, against the registered commands.
import { Fragment, type ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Popover, MenuSeparator } from '../../../components/menu';
import { Button, cx, Divider, EmptyState, Icon, IconButton, PaneHead, Spinner, useMediaQuery } from '../../../components/ui';
import type { Editor, Pick } from '../core/editor';
import { keyLabel } from '../core/keys';
import { ICONS } from '../icons';
import { t } from '../texts';
import type { PreviewDrawer } from '../viewport/drawer';
import { Viewport } from '../viewport/Viewport';
import { CommandButton, CommandIcon, CommandIconButton, CommandItem, tipOf } from './parts';

/** Whether a key press is typing in a field, which leaves the editor's keys alone (but saving and the search) */
const typing = (e: KeyboardEvent) => e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
const IN_FIELDS = new Set(['file.save', 'search']);

const ACCEPT: Record<Pick, string> = { open: '.glb,.gltf,.bin,image/*', add: '.glb,.gltf,.bin,image/*', environment: '.hdr' };

export function Workspace({ editor, makeDrawer }: { editor: Editor; makeDrawer: () => PreviewDrawer }) {
  const { store } = editor;
  const wide = useMediaQuery('(min-width: 1024px)');
  const phone = !useMediaQuery('(min-width: 768px)');
  const input = useRef<HTMLInputElement>(null);
  const picking = useRef<Pick>('open');

  editor.pick = (what) => {
    picking.current = what;
    const el = input.current;
    if (!el) return;
    el.accept = ACCEPT[what];
    el.multiple = what !== 'environment';
    el.click();
  };

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      // A layer over the workspace (the search, the render) takes its own keys
      if (e.defaultPrevented || editor.searching.value || editor.rendering.value) return;
      const c = editor.commandFor(e);
      if (!c || (typing(e) && !IN_FIELDS.has(c.id))) return;
      e.preventDefault();
      editor.run(c);
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, [editor]);

  // The rail's panels: one with a pane of its own on a wide screen (the scene's tree) is in the rail elsewhere
  const panels = editor.panels.filter((p) => !p.pane || !wide);
  const panel = panels.find((p) => p.id === editor.panel.value) ?? panels.find((p) => p.selection) ?? panels[0];
  // A selection made in the view shows a panel of the selection, unless one is shown
  const selected = store.selected.value;
  useEffect(() => {
    const shown = editor.panels.find((p) => p.id === editor.panel.value);
    const first = editor.panels.find((p) => p.selection);
    if (selected && !shown?.selection && first) editor.panel.value = first.id;
  }, [selected, editor]);

  const empty = store.scene.value.roots.length === 0;
  const files = (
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
  );
  const view = (
    <Viewport editor={editor} makeDrawer={makeDrawer}>
      {!empty && <ViewBar editor={editor} />}
      {empty && <Welcome editor={editor} />}
    </Viewport>
  );
  const PanelView = panel?.view;

  return (
    <div class="flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
      <TopBar editor={editor} phone={phone} wide={wide} />
      <Problem editor={editor} />
      {phone ? (
        <>
          <main class="relative min-h-0 flex-1">{view}</main>
          <nav class="flex items-center justify-around border-t border-line px-2 py-1" aria-label={t('tools')}>
            <Tools editor={editor} />
          </nav>
          <section class="flex h-[44dvh] flex-col border-t border-line" aria-label={t('properties')}>
            <div class="scroll-thin flex shrink-0 gap-1 overflow-x-auto px-2 py-2" role="group" aria-label={t('properties')}>
              {panels.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-current={p.id === panel?.id ? 'true' : undefined}
                  class={cx('h-8 shrink-0 rounded-full border px-3 text-xs font-medium transition-colors duration-200', p.id === panel?.id ? 'border-transparent bg-accent-soft text-ink-strong' : 'border-line text-muted hover:text-ink')}
                  onClick={() => (editor.panel.value = p.id)}
                >
                  {p.title()}
                </button>
              ))}
            </div>
            <div class="scroll-thin min-h-0 flex-1 overflow-y-auto border-t border-line">{PanelView && <PanelView editor={editor} />}</div>
          </section>
        </>
      ) : (
        <div class="flex min-h-0 flex-1">
          <nav class="flex w-11 shrink-0 flex-col items-center gap-0.5 border-r border-line py-1.5" aria-label={t('tools')}>
            <Tools editor={editor} vertical />
          </nav>
          <main class="relative min-w-0 flex-1">{view}</main>
          <Dock editor={editor} wide={wide} panels={panels} panel={panel?.id ?? ''}>
            {PanelView && <PanelView editor={editor} />}
          </Dock>
        </div>
      )}
      {!phone && <StatusBar editor={editor} />}
      {files}
    </div>
  );
}

function TopBar({ editor, phone, wide }: { editor: Editor; phone: boolean; wide: boolean }) {
  const { store } = editor;
  const [menu, setMenu] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const search = editor.command('search');
  const render = editor.command('render');
  const menuItems = editor.commands.filter((c) => c.menu === 'file' && editor.can(c));
  const adds = editor.commands.filter((c) => c.menu === 'add' && editor.can(c));
  return (
    <header class="flex h-10 shrink-0 items-center gap-1.5 border-b border-line px-1.5 pointer-coarse:h-12">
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
      <h1 class="min-w-0 truncate px-1 text-[13px] font-semibold text-ink-strong" data-tip={store.fileName.value}>
        {store.scene.value.roots.length ? store.fileName.value : t('title')}
      </h1>
      {store.busy.value && <Spinner />}
      {search &&
        (wide ? (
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
      {!phone && (
        <>
          <CommandIconButton editor={editor} id="edit.undo" />
          <CommandIconButton editor={editor} id="edit.redo" />
        </>
      )}
      {render && editor.host.renderer && (
        <Button size="dense" variant="primary" disabled={!editor.can(render)} title={tipOf(render)} onClick={() => editor.run(render)}>
          <CommandIcon icon={render.icon} class="size-3.5" />
          {render.title()}
        </Button>
      )}
    </header>
  );
}

/** The tools, then adding and framing */
function Tools({ editor, vertical }: { editor: Editor; vertical?: boolean }) {
  const [adding, setAdding] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const adds = editor.commands.filter((c) => c.menu === 'add' && editor.can(c));
  return (
    <>
      {editor.tools.map((tool) => (
        <CommandIconButton key={tool.id} editor={editor} id={`tool.${tool.id}`} />
      ))}
      <span aria-hidden="true" class={vertical ? 'my-1.5 h-px w-5 bg-line' : 'mx-1.5 h-5 w-px bg-line'} />
      <div ref={anchor}>
        <IconButton size="dense" label={t('add')} aria-haspopup="menu" aria-expanded={adding} onClick={() => setAdding(!adding)}>
          <Icon name="plus" />
        </IconButton>
        {adding && (
          <Popover anchor={anchor.current} onClose={() => setAdding(false)} placement={vertical ? 'bottom-start' : 'top-start'} label={t('add')} class="w-56">
            {adds.map((c) => (
              <CommandItem key={c.id} editor={editor} command={c} onDone={() => setAdding(false)} />
            ))}
          </Popover>
        )}
      </div>
      <CommandIconButton editor={editor} id="view.frame" />
    </>
  );
}

/** Over the view, at its top: whether it looks through the shot's camera, and setting that camera here */
function ViewBar({ editor }: { editor: Editor }) {
  return (
    <div class="pointer-events-none absolute inset-x-2 top-2 flex flex-wrap gap-1.5 [&>*]:pointer-events-auto">
      <CommandButton editor={editor} id="view.through" variant="ghost" class="frosted" />
      {!editor.store.through.value && <CommandButton editor={editor} id="camera.toView" variant="ghost" class="frosted" />}
    </div>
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
 * The properties at the right: the panel shown, and the rail at the right edge that picks it. Folding moves the panel
 * out under the rail (`reflow`, by transform), and the view takes the room once it is out.
 */
function Dock({ editor, wide, panels, panel, children }: { editor: Editor; wide: boolean; panels: Editor['panels']; panel: string; children: ComponentChildren }) {
  const [width, setWidth] = useState(320);
  const [paneHeight, setPaneHeight] = useState(200);
  const open = editor.dockOpen.value;
  // Out: the panel moved out of sight; it gives its room back only then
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
  const current = panels.find((p) => p.id === panel);
  const panes = wide ? editor.panels.filter((p) => p.pane) : [];
  return (
    <>
      {!out && <Divider label={t('resize.dock')} orientation="vertical" value={width} min={260} max={560} grows="left" onChange={setWidth} />}
      <aside class="flex shrink-0" aria-label={t('properties')}>
        {!out && (
          <div
            class={cx('flex min-h-0 flex-col transition-[translate,opacity] duration-[var(--reflow)] ease-[var(--ease-out)] motion-reduce:transition-none', !shown && 'translate-x-full opacity-0')}
            style={{ width: `${width}px` }}
            onTransitionEnd={(e) => e.target === e.currentTarget && !open && setOut(true)}
          >
            {panes.map((p) => (
              <Fragment key={p.id}>
                <section class="flex min-h-0 flex-col" style={{ height: `${paneHeight}px` }} aria-label={p.title()}>
                  <PaneHead title={p.title()} />
                  <div class="scroll-thin min-h-0 flex-1 overflow-y-auto">
                    <p.view editor={editor} />
                  </div>
                </section>
                <Divider label={t('resize.pane', { name: p.title() })} orientation="horizontal" value={paneHeight} min={96} max={520} grows="down" onChange={setPaneHeight} />
              </Fragment>
            ))}
            <section class="flex min-h-0 flex-1 flex-col" aria-label={current?.title()}>
              <PaneHead title={current?.title() ?? ''} />
              <div class="scroll-thin min-h-0 flex-1 overflow-y-auto">{children}</div>
            </section>
          </div>
        )}
        <nav class="relative z-10 flex w-10 flex-col items-center gap-0.5 border-l border-line bg-canvas py-1.5" aria-label={t('panels')}>
          {panels.map((p) => {
            const on = open && p.id === panel;
            return (
              <IconButton
                key={p.id}
                size="dense"
                label={p.title()}
                aria-current={on ? 'true' : undefined}
                class={cx(on && 'bg-accent-soft text-ink-strong')}
                onClick={() => {
                  editor.panel.value = p.id;
                  editor.dockOpen.value = true;
                }}
              >
                <CommandIcon icon={p.icon} />
              </IconButton>
            );
          })}
          <IconButton size="dense" label={t(open ? 'dock.fold' : 'dock.unfold')} class="mt-auto" onClick={() => (editor.dockOpen.value = !open)}>
            <CommandIcon icon={ICONS.fold} class={cx('size-4 transition-transform duration-300', !open && 'rotate-180')} />
          </IconButton>
        </nav>
      </aside>
    </>
  );
}

/** At the bottom: what to press now and what it does, and what is selected */
function StatusBar({ editor }: { editor: Editor }) {
  const { store } = editor;
  const tool = editor.tool(store.tool.value);
  const hints = store.pickingFocus.value
    ? [
        { press: t('press.click'), does: t('hint.focus') },
        { press: 'Esc', does: t('hint.stop') }
      ]
    : (tool?.hints() ?? []);
  const id = store.selected.value;
  const selected = id ? store.scene.value.objects[id]?.name : null;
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
