// The scene editor: a bar of actions, the objects' tree, the view, and the panels of what is selected, the camera, the
// light and the picture. Where the scene is saved and what draws the final picture are its host's (props).
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Vector3 } from 'three';
import { Popover, MenuItem } from '../../components/menu';
import { Button, EmptyState, Icon, IconButton, Segmented, Spinner, useMediaQuery } from '../../components/ui';
import { t } from './texts';
import { CameraPanel } from './panels/CameraPanel';
import { LightPanel } from './panels/LightPanel';
import { ObjectPanel } from './panels/ObjectPanel';
import { Outliner } from './panels/Outliner';
import { RenderPanel } from './panels/RenderPanel';
import type { FinalRenderer } from './render';
import { download, RenderView } from './RenderView';
import { EditorStore, framing, type Shape } from './store';
import type { PreviewDrawer } from './viewport/drawer';
import type { Tool } from './viewport/overlay';
import { Viewport } from './viewport/Viewport';
import { WebglDrawer } from './viewport/webgl-drawer';

type Tab = 'object' | 'camera' | 'light' | 'render';

export interface SceneEditorProps {
  /** What draws the final picture; without one there is no Render */
  renderer?: FinalRenderer;
  /** What draws the preview (three.js's WebGL renderer without one) */
  makeDrawer?: () => PreviewDrawer;
  /** Where a saved scene goes (a download without it) */
  onSave?: (file: Blob, name: string) => void;
}

/** Whether a key press is typing in a field, which the editor's keys leave alone */
const typing = (e: KeyboardEvent) => e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));

export function SceneEditor({ renderer, makeDrawer = () => new WebglDrawer(), onSave = download }: SceneEditorProps) {
  const store = useMemo(() => new EditorStore(), []);
  const wide = useMediaQuery('(min-width: 1024px)');
  const [tab, setTab] = useState<Tab>('object');
  const [adding, setAdding] = useState(false);
  const [rendering, setRendering] = useState(false);
  const openInput = useRef<HTMLInputElement>(null);
  const addInput = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLDivElement>(null);
  const state = store.scene.value;
  const history = store.history.value;
  const selected = store.selected.value;

  // A selection made in the view shows its panel
  useEffect(() => {
    if (selected) setTab('object');
  }, [selected]);

  const frameSelection = () => {
    const object = selected ? store.models.object(selected) : undefined;
    const box = (object && store.models.bounds(object)) ?? store.models.bounds();
    if (!box) return;
    const { position, target, fovY } = state.camera;
    const centre = box.getCenter(new Vector3());
    const radius = Math.max(box.min.distanceTo(box.max) / 2, 1e-3);
    const made = framing([centre.x, centre.y, centre.z], radius, fovY);
    // From where the camera looks now
    const from = position.map((p, i) => p - (target[i] ?? 0));
    const length = Math.hypot(...from) || 1;
    const distance = Math.hypot(...made.position.map((p, i) => p - (made.target[i] ?? 0)));
    store.update((s) => ({ ...s, camera: { ...s.camera, target: made.target, position: [centre.x + ((from[0] ?? 0) / length) * distance, centre.y + ((from[1] ?? 0) / length) * distance, centre.z + ((from[2] ?? 0) / length) * distance] } }));
  };

  const save = async () => onSave(await store.save(), store.fileName.value);

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (typing(e) || rendering) return;
      const mod = e.metaKey || e.ctrlKey;
      const tools: Record<string, Tool> = { w: 'translate', e: 'rotate', r: 'scale' };
      if (mod && e.key.toLowerCase() === 'z') store[e.shiftKey ? 'redo' : 'undo']();
      else if (mod && e.key.toLowerCase() === 'y') store.redo();
      else if (mod && e.key.toLowerCase() === 's') void save();
      else if (mod) return;
      else if (tools[e.key]) store.tool.value = tools[e.key] ?? 'translate';
      else if (e.key === 'f') frameSelection();
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) store.remove(selected);
      else if (e.key === 'Escape' && store.pickingFocus.value) store.pickingFocus.value = false;
      else if (e.key === 'Escape' && selected) store.select(null);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  });

  const files = (input: HTMLInputElement, take: (f: File[]) => Promise<void>) => {
    const list = [...(input.files ?? [])];
    input.value = '';
    if (list.length) void take(list);
  };
  const addShape = (kind: Shape) => {
    setAdding(false);
    void store.addShape(kind);
  };
  const tabs: { id: Tab; label: string }[] = [
    { id: 'object', label: t('tab.object') },
    { id: 'camera', label: t('tab.camera') },
    { id: 'light', label: t('tab.light') },
    { id: 'render', label: t('tab.render') }
  ];

  return (
    <div class="flex h-dvh flex-col bg-canvas text-ink">
      <header class="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <h1 class="mr-auto min-w-0 truncate text-sm font-semibold text-ink-strong" data-tip={store.fileName.value}>
          {state.roots.length ? store.fileName.value : t('title')}
        </h1>
        {store.busy.value && <Spinner />}
        <Button variant="outline" onClick={() => openInput.current?.click()}>
          <Icon name="folder" />
          <span class="max-sm:sr-only">{t('open')}</span>
        </Button>
        <div ref={addButton}>
          <Button variant="outline" aria-haspopup="menu" aria-expanded={adding} onClick={() => setAdding(!adding)}>
            <Icon name="plus" />
            <span class="max-sm:sr-only">{t('add')}</span>
          </Button>
          {adding && (
            <Popover anchor={addButton.current} onClose={() => setAdding(false)} placement="bottom-end" label={t('add')} class="w-56">
              <MenuItem icon={<Icon name="upload" />} onSelect={() => (setAdding(false), addInput.current?.click())}>
                {t('add.model')}
              </MenuItem>
              <MenuItem icon={<Icon name="grid" />} onSelect={() => addShape('plane')}>
                {t('add.plane')}
              </MenuItem>
              <MenuItem icon={<Icon name="archive" />} onSelect={() => addShape('box')}>
                {t('add.box')}
              </MenuItem>
              <MenuItem icon={<Icon name="globe" />} onSelect={() => addShape('sphere')}>
                {t('add.sphere')}
              </MenuItem>
            </Popover>
          )}
        </div>
        <IconButton label={t('undo')} disabled={!history.past.length} onClick={() => store.undo()}>
          <Icon name="refresh" class="size-4 -scale-x-100" />
        </IconButton>
        <IconButton label={t('redo')} disabled={!history.future.length} onClick={() => store.redo()}>
          <Icon name="refresh" />
        </IconButton>
        <Button variant="outline" disabled={!state.roots.length} onClick={() => void save()}>
          <Icon name="download" />
          <span class="max-sm:sr-only">{t('save')}</span>
        </Button>
        {renderer && (
          <Button variant="primary" class="max-sm:w-full" disabled={!state.roots.length} onClick={() => setRendering(true)}>
            <Icon name="image" />
            {t('render')}
          </Button>
        )}
        <input ref={openInput} type="file" multiple accept=".glb,.gltf,.bin,image/*" class="hidden" onChange={(e) => files(e.currentTarget, (f) => store.open(f))} />
        <input ref={addInput} type="file" multiple accept=".glb,.gltf,.bin,image/*" class="hidden" onChange={(e) => files(e.currentTarget, (f) => store.add(f))} />
      </header>
      {store.error.value && (
        <div role="alert" class="flex items-start gap-3 border-b border-danger/40 bg-danger-soft px-4 py-2.5 text-sm text-danger">
          <div class="min-w-0 flex-1">
            <p>{t('error.load')}</p>
            <p class="mt-0.5 font-mono text-xs break-words opacity-80">{store.error.value}</p>
          </div>
          <IconButton label={t('close')} onClick={() => (store.error.value = null)}>
            <Icon name="x" />
          </IconButton>
        </div>
      )}
      <div class="flex min-h-0 flex-1 flex-col md:flex-row">
        {wide && (
          <aside class="scroll-thin w-60 shrink-0 overflow-y-auto border-r border-line p-3" aria-label={t('outliner.title')}>
            <h2 class="px-2 pb-2 text-xs font-semibold text-faint">{t('outliner.title')}</h2>
            <Outliner store={store} />
          </aside>
        )}
        <main class="relative min-h-[50dvh] flex-1 md:min-h-0">
          <Viewport store={store} makeDrawer={makeDrawer} />
          {state.roots.length === 0 && (
            <div class="pointer-events-none absolute inset-0 grid place-items-center p-6">
              <div class="frosted pointer-events-auto max-w-sm rounded-[22px] p-6 text-center">
                <EmptyState icon="files">{t('empty')}</EmptyState>
                <div class="flex flex-wrap justify-center gap-2">
                  <Button variant="primary" onClick={() => openInput.current?.click()}>
                    <Icon name="folder" />
                    {t('open')}
                  </Button>
                  <Button variant="outline" onClick={() => addShape('sphere')}>
                    <Icon name="plus" />
                    {t('add.sphere')}
                  </Button>
                </div>
              </div>
            </div>
          )}
          {state.roots.length > 0 && (
            <div class="absolute top-3 left-3 flex items-center gap-2">
              <Segmented
                size="sm"
                label={t('tool')}
                items={[
                  { id: 'translate', label: t('tool.translate') },
                  { id: 'rotate', label: t('tool.rotate') },
                  { id: 'scale', label: t('tool.scale') }
                ]}
                value={store.tool.value}
                onChange={(v) => (store.tool.value = v)}
                class="frosted"
              />
              <IconButton label={t('frame')} class="frosted" onClick={frameSelection}>
                <Icon name="expand" />
              </IconButton>
            </div>
          )}
        </main>
        <aside class="flex min-h-0 w-full shrink-0 flex-col border-t border-line md:w-[22rem] md:border-t-0 md:border-l" aria-label={t('inspector')}>
          <div class="border-b border-line p-3">
            <Segmented stretch size="sm" label={t('inspector')} items={tabs} value={tab} onChange={setTab} />
          </div>
          <div class="scroll-thin min-h-0 flex-1 overflow-y-auto p-4">
            {tab === 'object' && (
              <>
                {/* The tree has a column of its own on a wide screen, and heads the object's panel otherwise */}
                {!wide && state.roots.length > 0 && (
                  <section class="mb-8" aria-label={t('outliner.title')}>
                    <h2 class="pb-2 text-xs font-semibold text-faint">{t('outliner.title')}</h2>
                    <div class="scroll-thin max-h-48 overflow-y-auto">
                      <Outliner store={store} />
                    </div>
                  </section>
                )}
                <ObjectPanel store={store} />
              </>
            )}
            {tab === 'camera' && <CameraPanel store={store} />}
            {tab === 'light' && <LightPanel store={store} />}
            {tab === 'render' && <RenderPanel store={store} />}
          </div>
        </aside>
      </div>
      {rendering && renderer && <RenderView store={store} renderer={renderer} onClose={() => setRendering(false)} />}
    </div>
  );
}
