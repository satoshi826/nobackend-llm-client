// The final picture as it gathers, in a layer over the editor: stop it, save it as a PNG, and set its exposure and
// tone mapping while looking at it (they are the scene's, so the preview follows)
import { useEffect, useRef, useState } from 'preact/hooks';
import { Color } from 'three';
import { Button, Icon, Modal, Segmented, Slider } from '../../components/ui';
import { formatNumber } from '../../lib/i18n';
import { exposureOf, TONE_MAPPINGS } from '../../lib/scene/model';
import { toneMap } from '../../lib/scene/tone';
import { t } from './texts';
import { NoRenderer, renderCamera, renderSun, type FinalRenderer, type RenderProgress } from './render';
import type { EditorStore } from './store';
import { finalEnvironment } from './three/environment';

export function download(blob: Blob, name: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function RenderView({ store, renderer, onClose }: { store: EditorStore; renderer: FinalRenderer; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const last = useRef<RenderProgress | null>(null);
  const stop = useRef<AbortController | null>(null);
  const [size] = useState(() => {
    const { render, animation } = store.state;
    // An animated scene's picture is of a frame, which its file name says
    const frame = animation.clips.length > 0 ? `-${String(Math.round(store.time.value * animation.fps)).padStart(4, '0')}` : '';
    return { width: render.width, height: render.height, samples: render.samples, name: store.fileName.value.replace(/\.gl(b|tf)$/i, '') + frame + '.png' };
  });
  const [samples, setSamples] = useState(0);
  const [simpler, setSimpler] = useState(false);
  const [running, setRunning] = useState(true);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<{ text: string; detail?: string } | null>(null);
  const exposure = exposureOf(store.scene.value);
  const { toneMapping } = store.scene.value.render;

  const show = () => {
    const c = canvas.current?.getContext('2d');
    const p = last.current;
    if (!c || !p) return;
    c.putImageData(new ImageData(toneMap(p.pixels, exposureOf(store.state), store.state.render.toneMapping), size.width, size.height), 0, 0);
  };

  useEffect(() => {
    const state = store.state;
    const look = finalEnvironment(state, store.environmentImage.value);
    const abort = new AbortController();
    stop.current = abort;
    const began = performance.now();
    const clock = setInterval(() => setSeconds(Math.floor((performance.now() - began) / 1000)), 1000);
    let frame = 0;
    const progress = (p: RenderProgress) => {
      last.current = p;
      setSamples(p.samples);
      setSimpler(p.simpler === true);
      if (!frame) frame = requestAnimationFrame(() => ((frame = 0), show()));
    };
    if (!look) {
      setError({ text: t('render.noEnvironment') });
      setRunning(false);
      clearInterval(clock);
      return;
    }
    const background = state.background.type === 'color' ? new Color().setRGB(...state.background.color) : null;
    renderer
      .render({ models: store.models.root, look, sun: renderSun(state), background, camera: renderCamera(store.shot()), width: size.width, height: size.height, samples: size.samples, bounces: state.render.bounces, exposure: 2 ** exposureOf(state) }, progress, abort.signal)
      .catch((e: unknown) => setError(e instanceof NoRenderer ? { text: t('render.noWebgpu') } : { text: t('render.failed'), detail: e instanceof Error ? e.message : String(e) }))
      .finally(() => {
        setRunning(false);
        clearInterval(clock);
        if (look.texture !== store.environmentImage.value?.texture) look.texture.dispose();
      });
    return () => {
      abort.abort();
      clearInterval(clock);
      cancelAnimationFrame(frame);
    };
    // oxlint-disable-next-line react/exhaustive-deps -- started once, with the scene as it is when the layer opens
  }, []);

  // oxlint-disable-next-line react/exhaustive-deps -- a new exposure or tone mapping is shown at once from the picture so far
  useEffect(() => show(), [exposure, toneMapping]);

  const save = () =>
    canvas.current?.toBlob((blob) => {
      if (blob) download(blob, size.name);
    }, 'image/png');
  const set = (change: { exposure?: number; toneMapping?: (typeof TONE_MAPPINGS)[number] }, key: string) => store.update((s) => ({ ...s, render: { ...s.render, ...change } }), `render:${key}`);

  return (
    <Modal title={t('render.title')} onClose={onClose} wide fixed fullOnPhone bare>
      <div class="flex min-h-0 flex-1 flex-col">
        {/* One track the size of the room, so the picture shrinks into it rather than the row growing to the picture */}
        <div class="relative grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] place-items-center bg-sunken p-3">
          <canvas ref={canvas} width={size.width} height={size.height} role="img" aria-label={t('render.picture')} class="max-h-full max-w-full rounded-lg object-contain" style={{ aspectRatio: `${size.width} / ${size.height}` }} />
          {error && (
            <div role="alert" class="absolute inset-x-4 top-4 rounded-2xl border border-danger/40 bg-danger-soft p-4 text-sm text-danger">
              <p>{error.text}</p>
              {error.detail && <p class="mt-1 font-mono text-xs break-words opacity-80">{error.detail}</p>}
            </div>
          )}
        </div>
        <div class="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-line px-5 py-3">
          <p role="status" class="text-sm tabular-nums text-muted">
            {t(running ? 'render.running' : 'render.stopped', { samples: formatNumber(samples), total: formatNumber(size.samples), seconds: formatNumber(seconds) })}
          </p>
          <Slider class="min-w-44 flex-1" label={t('render.exposure')} value={exposure} min={-5} max={5} step={0.1} format={(v) => `${v > 0 ? '+' : ''}${formatNumber(v, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} EV`} onChange={(v) => set({ exposure: v }, 'exposure')} />
          <Segmented size="sm" label={t('render.toneMapping')} items={TONE_MAPPINGS.map((id) => ({ id, label: t(`tone.${id}`) }))} value={toneMapping} onChange={(m) => set({ toneMapping: m }, 'tone')} />
          {simpler && <p class="basis-full text-sm text-muted">{t('render.simpler')}</p>}
          <div class="ml-auto flex gap-2">
            <Button variant="outline" disabled={!running} onClick={() => stop.current?.abort()}>
              <Icon name="stop" />
              {t('render.stop')}
            </Button>
            <Button variant="primary" disabled={samples === 0} onClick={save}>
              <Icon name="download" />
              {t('render.savePng')}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
