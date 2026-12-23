// What a video of the clip shown will be, asked before it is made: its size and the stretch of the timeline, and what
// they come to. Making it is the host's (core/editor.ts EditorHost), which shows how it goes
import { createPortal } from 'preact/compat';
import { useEffect, useState } from 'preact/hooks';
import { Button, Icon, Modal, Segmented, Spinner } from '../../components/ui';
import { NumberField } from '../../components/ui/dense';
import { formatList, formatNumber } from '../../lib/i18n';
import type { AnimationState, SceneState } from '../../lib/scene/model';
import type { Editor, EditorHost, SceneVideo } from './core/editor';
import { t } from './texts';

type Video = NonNullable<EditorHost['video']>;

/** As lib/scene/animation.ts has it, which loads with the animation mode */
const activeClip = ({ clips, active }: AnimationState) => clips[active];

/** The sizes to choose from, by their shorter side in px */
const SIDES = ['480', '720', '1080'] as const;

/** The picture's shape at a shorter side, no side above `most`; H.264 takes even sides only */
export function sizeAt({ width, height }: { width: number; height: number }, short: number, most: number): { width: number; height: number } {
  const scale = Math.min(short / Math.min(width, height), most / Math.max(width, height));
  const even = (v: number) => Math.max(2, Math.round((v * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

/** What of the scene as the editor shows it a video goes without */
export function leftOut({ animation, camera, environment }: SceneState): ('materials' | 'lights' | 'lens' | 'blur' | 'hdr')[] {
  const clip = activeClip(animation);
  const targets = clip?.tracks.map((x) => x.target) ?? [];
  return [
    ...(targets.some((x) => 'material' in x) || clip?.others.some((x) => x.path.startsWith('/materials/')) ? (['materials'] as const) : []),
    ...(targets.some((x) => ('object' in x && x.path.startsWith('light.')) || ('sun' in x && x.sun !== 'azimuth' && x.sun !== 'elevation')) ? (['lights'] as const) : []),
    ...(targets.some((x) => 'camera' in x && x.camera !== 'position' && x.camera !== 'target') ? (['lens'] as const) : []),
    ...(camera.fStop > 0 ? (['blur'] as const) : []),
    ...(environment.type === 'image' ? (['hdr'] as const) : [])
  ];
}

export function VideoDialog({ editor, video, onClose }: { editor: Editor; video: Video; onClose: () => void }) {
  const clip = activeClip(editor.store.base.value.animation);
  // Over the whole page: the pane beside the chat, which holds the editor, is narrow and a translucent layer itself
  return createPortal(
    <Modal title={t('video.title')} onClose={onClose}>
      {clip ? (
        <Choices editor={editor} video={video} length={clip.length} onClose={onClose} />
      ) : (
        <div class="space-y-4 text-sm">
          <p>{t('video.noAnimation')}</p>
          <div class="flex justify-end">
            <Button
              variant="primary"
              onClick={() => {
                onClose();
                void editor.open('animation');
              }}
            >
              {t('video.animate')}
            </Button>
          </div>
        </div>
      )}
    </Modal>,
    document.body
  );
}

function Choices({ editor: { store }, video, length, onClose }: { editor: Editor; video: Video; length: number; onClose: () => void }) {
  const { most } = video;
  const scene = store.base.value;
  const fps = Math.min(scene.animation.fps, most.fps);
  const last = Math.max(1, Math.round(length * fps));
  const [side, setSide] = useState<(typeof SIDES)[number]>('720');
  const [range, setRange] = useState({ from: 0, to: Math.min(last, most.frames - 1) });
  const { width, height } = sizeAt(scene.render, Number(side), most.side);
  const { from, to } = range;
  const [here, setHere] = useState<Awaited<ReturnType<Video['here']>> | null>(null);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void video.here({ width, height, fps, from, to }).then((x) => alive && setHere(x));
    return () => {
      alive = false;
    };
  }, [video, width, height, fps, from, to]);

  const start = async () => {
    setStarting(true);
    setFailed(null);
    try {
      const glb = await store.saveClip();
      if (glb) {
        await video.start(glb, { width, height, fps, from, to } satisfies SceneVideo);
        return onClose();
      }
      setFailed(store.error.value?.message ?? '');
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    }
    setStarting(false);
  };

  const seconds = (frames: number) => formatNumber(frames / fps, { maximumFractionDigits: 1 });
  const lost = leftOut(scene);
  const row = 'flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-1';
  return (
    <div class="space-y-4 text-sm">
      <div class="space-y-1">
        <div class={row}>
          <span class="text-muted">{t('video.size')}</span>
          <Segmented size="sm" label={t('video.size')} items={SIDES.map((id) => ({ id, label: `${id}p` }))} value={side} onChange={setSide} />
        </div>
        <div class={row}>
          <span class="text-muted">{t('video.range')}</span>
          <span class="flex items-center gap-2">
            <span class="w-18">
              <NumberField label={t('video.from')} value={from} min={0} max={last} step={1} digits={0} onChange={(v) => setRange({ from: Math.round(v), to: Math.min(Math.max(to, Math.round(v)), Math.round(v) + most.frames - 1) })} />
            </span>
            <span aria-hidden="true">–</span>
            <span class="w-18">
              <NumberField label={t('video.to')} value={to} min={0} max={last} step={1} digits={0} onChange={(v) => setRange({ from: Math.max(Math.min(from, Math.round(v)), Math.round(v) - most.frames + 1), to: Math.round(v) })} />
            </span>
          </span>
        </div>
        <div class={row}>
          <span class="text-muted">{t('video.video')}</span>
          <span class="tabular-nums">{t('video.facts', { width, height, fps: formatNumber(fps), seconds: seconds(to - from + 1) })}</span>
        </div>
        <div class={row}>
          <span class="text-muted">{t('video.time')}</span>
          <span class="tabular-nums">{here ? (here.ms < 60_000 ? t('video.underMinute') : t('video.minutes', { n: formatNumber(Math.round(here.ms / 60_000)) })) : <Spinner class="size-4 text-faint" />}</span>
        </div>
      </div>
      <div class="space-y-1 text-xs text-muted">
        {here && !here.traced && <p>{t('video.rasterized')}</p>}
        {lost.length > 0 && <p>{t('video.leftOut', { list: formatList(lost.map((x) => t(`video.${x}`))) })}</p>}
        <p>{t('video.apart')}</p>
      </div>
      {here && !here.encodes && (
        <p role="alert" class="text-danger">
          {t('video.noEncoder')}
        </p>
      )}
      {failed !== null && (
        <div role="alert" class="text-danger">
          <p>{t('video.failed')}</p>
          {failed && <p class="mt-1 text-xs break-words">{failed}</p>}
        </div>
      )}
      <div class="flex justify-end">
        <Button variant="primary" disabled={!here?.encodes || starting} onClick={() => void start()}>
          {starting ? <Spinner class="size-4" /> : <Icon name="video" />}
          {t(starting ? 'video.starting' : 'video.start')}
        </Button>
      </div>
    </div>
  );
}
