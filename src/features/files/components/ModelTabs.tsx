// What the drawer of a 3D model's view holds (ModelControls.on-use.tsx), a tab each. A function to come is an entry of TABS
import type { ComponentChildren, FunctionComponent } from 'preact';
import { useContext, useEffect, useState } from 'preact/hooks';
import { InPane } from '../../../components/preview/Preview';
import { Button, cx, Icon, IconPath, Segmented, Spinner } from '../../../components/ui';
import type { FileEntry } from '../../../lib/db/catalog';
import { formatBytes, formatChanged, formatNumber } from '../../../lib/i18n';
import type { ModelFacts } from '../../../lib/sandbox/view-3d.on-use';
import type { LightSettings } from '../../../lib/scene/gltf';
import { firstLight, hasOwnLight, litBy, TURNS, VIEW_LIGHTS, VIEW_STYLES, type Viewing, type ViewLight, type ViewStyle } from '../../../lib/scene/view-light';
import { baseName } from '../../../lib/paths';
import { openPreview } from '../../../state/screen/preview';
import { fileEntry } from '../state';
import { savePicture } from '../state/models.on-use';
import { FileThumb, Restore, useFileNow } from './Changes';
import { directionText, LightDial } from './LightDial';
import { typeLabel, WebSource } from './common';
import { t } from './model-view-messages';

/** A model's view, for its tools */
export interface ModelTools {
  f: FileEntry;
  viewing: Viewing;
  /** The light the file says */
  own: LightSettings;
  /** Once its first frame is drawn */
  facts: ModelFacts | null;
  onChange(next: Partial<Viewing>): void;
  /** A picture of it as it is seen; null when there is none */
  picture(size: { width: number; height: number }): Promise<Blob | null>;
  /** The version it is compared with cannot be shown */
  comparedFailed: boolean;
}

const SUN = 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4';
const CAMERA = 'M4 8h3l2-3h6l2 3h3v11H4zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z';

/** A ball as each light shows it, drawn once by hand: what tells the lights apart at a glance */
const SAMPLES: Record<Exclude<ViewLight, 'own'>, { behind: string; ball: string }> = {
  studio: { behind: 'radial-gradient(#4a5267, #1c1f2a)', ball: 'radial-gradient(circle at 64% 28%, #fff, #e3e6ec 34%, #9aa1b0 72%, #6d7485)' },
  sky: { behind: 'linear-gradient(#5b8fc9, #c4dbee 58%, #a7a298 60%, #8d887d)', ball: 'radial-gradient(circle at 66% 24%, #fffdf4, #dfe6ec 36%, #93a7bd 74%, #6f8298)' },
  evening: { behind: 'linear-gradient(#4b5a7a, #d79a6c 58%, #5a463f 60%, #3b302e)', ball: 'radial-gradient(circle at 14% 46%, #ffd9a4, #d58f5c 30%, #6a5a66 66%, #453f50)' },
  room: { behind: 'radial-gradient(#23252e, #0e0f14)', ball: 'radial-gradient(circle at 26% 26%, #ffe2ba, #b08a63 30%, #3c332f 64%, #17161a)' }
};

/** One of a few to choose from: a small picture over its name */
function Choice({ chosen, onClick, picture, children }: { chosen: boolean; onClick(): void; picture: ComponentChildren; children: ComponentChildren }) {
  return (
    <button type="button" aria-current={chosen || undefined} onClick={onClick} class="group/choice flex min-w-0 flex-col items-center gap-1 text-xs">
      <span class={cx('grid h-14 w-full place-items-center overflow-hidden rounded-xl border-2 transition-colors duration-200', chosen ? 'border-accent' : 'border-transparent group-hover/choice:border-line-strong')}>{picture}</span>
      <span class={cx('max-w-full truncate', chosen ? 'text-ink-strong' : 'text-muted group-hover/choice:text-ink')}>{children}</span>
    </button>
  );
}

const Head = ({ children, value, class: className }: { children: ComponentChildren; value?: ComponentChildren; class?: string }) => (
  <div class={cx('mb-1.5 flex justify-between gap-3 text-xs text-muted', className)}>
    <span class="shrink-0">{children}</span>
    <span class="truncate text-ink tabular-nums">{value}</span>
  </div>
);

/** The halves of a tab: one under the other, side by side in a wide drawer */
const HALVES = 'grid items-start gap-x-6 gap-y-4 @xl:grid-cols-2';

/** A ball in each way of drawing it */
const DRAWN: Record<ViewStyle, ComponentChildren> = {
  shaded: <span class="size-9 rounded-full" style={{ background: SAMPLES.studio.ball }} />,
  wireframe: <IconPath d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 3c-5 5-5 13 0 18M12 3c5 5 5 13 0 18M3 12h18M4.5 7.5h15M4.5 16.5h15" class="size-10 [stroke-width:.9]" />,
  through: <span class="size-9 rounded-full border border-ink/60 opacity-80" style={{ background: 'radial-gradient(circle at 50% 55%, #9aa1b0 0 28%, transparent 30%), radial-gradient(circle at 64% 28%, #ffffff66, #ffffff1a 60%)' }} />
};

function StyleTab({ viewing, onChange }: ModelTools) {
  return (
    <div role="group" aria-label={t('tab.style')} class="grid grid-cols-3 gap-2 @xl:grid-cols-6">
      {VIEW_STYLES.map((style) => (
        <Choice key={style} chosen={style === (viewing.style ?? 'shaded')} onClick={() => onChange({ style })} picture={DRAWN[style]}>
          {t(`style.${style}`)}
        </Choice>
      ))}
    </div>
  );
}

function LightTab({ viewing, own, onChange }: ModelTools) {
  const light = viewing.light ?? firstLight(own);
  const lit = litBy(viewing, own);
  const plainFirst = litBy({ light }, own).background.type === 'color';
  const lights = VIEW_LIGHTS.filter((l) => l !== 'own' || hasOwnLight(own));
  return (
    <div class={HALVES}>
      <div role="group" aria-label={t('light.label')} class={cx('grid gap-1.5', lights.length > 4 ? 'grid-cols-5' : 'grid-cols-4')}>
        {/* Another light comes from where it does, on the background it has */}
        {lights.map((l) => (
          <Choice key={l} chosen={l === light} onClick={() => l !== light && onChange({ light: l, direction: undefined, plain: undefined })} picture={l === 'own' ? <Icon name="file" class="size-6 text-muted" /> : <span class="grid size-full place-items-center" style={{ background: SAMPLES[l].behind }}><span class="size-8 rounded-full" style={{ background: SAMPLES[l].ball }} /></span>}>
            {t(`light.${l}`)}
          </Choice>
        ))}
      </div>
      <div class="flex items-center gap-4">
        <LightDial value={lit.sun} disabled={!lit.sun.on} onChange={(direction) => onChange({ direction })} />
        <div class="min-w-0 flex-1">
          <Head value={lit.sun.on && directionText(lit.sun)}>{t('light.direction')}</Head>
          <Head class="mt-3">{t('background.label')}</Head>
          <Segmented
            stretch
            class="pointer-coarse:[&_button]:h-10"
            label={t('background.label')}
            value={lit.background.type === 'color' ? 'plain' : 'light'}
            items={[
              { id: 'plain', label: t('background.plain') },
              { id: 'light', label: t('background.light') }
            ]}
            onChange={(id) => onChange({ plain: (id === 'plain') === plainFirst ? undefined : id === 'plain' })}
          />
        </div>
      </div>
    </div>
  );
}

function SidesTab({ viewing, onChange }: ModelTools) {
  return (
    <div role="group" aria-label={t('turn.label')} class="grid grid-cols-3 gap-2 @xl:grid-cols-4">
      {TURNS.map((name) => {
        const chosen = viewing.side?.name === name;
        return (
          <Button key={name} variant="outline" aria-current={chosen || undefined} class={cx('h-11 min-w-0 px-2!', name === 'reset' && 'col-span-3 @xl:col-span-1', chosen && 'border-accent! text-ink-strong')} onClick={() => onChange({ side: { name } })}>
            {t(`turn.${name}`)}
          </Button>
        );
      })}
    </div>
  );
}

const SHAPES = { tall: { width: 1536, height: 2048 }, square: { width: 2048, height: 2048 }, wide: { width: 2048, height: 1152 } };

function PictureTab({ f, facts, picture }: ModelTools) {
  const inPane = useContext(InPane);
  const [shape, setShape] = useState<keyof typeof SHAPES>('square');
  const [making, setMaking] = useState<'busy' | 'failed' | null>(null);
  const [madeId, setMadeId] = useState<string | null>(null);
  const made = madeId && fileEntry(madeId);
  const make = async () => {
    setMaking('busy');
    try {
      const blob = await picture(SHAPES[shape]);
      if (!blob) return setMaking('failed');
      setMadeId((await savePicture(f, blob)).id);
      setMaking(null);
    } catch {
      setMaking('failed');
    }
  };
  // Beside the chat it opens over it; in the preview, after the model, to step back to
  const open = (id: string) => (inPane ? openPreview([{ fileId: id }]) : openPreview([{ fileId: f.id }, { fileId: id }], 1));
  const { width, height } = SHAPES[shape];
  return (
    <div class={HALVES}>
      <div>
        <Head value={`${formatNumber(width)} × ${formatNumber(height)}`}>{t('picture.shape')}</Head>
        <Segmented
          stretch
          class="pointer-coarse:[&_button]:h-10"
          label={t('picture.shape')}
          value={shape}
          items={[
            { id: 'tall', label: t('picture.tall') },
            { id: 'square', label: t('picture.square') },
            { id: 'wide', label: t('picture.wide') }
          ]}
          onChange={(id) => setShape(id)}
        />
        {/* Not disabled while it makes one: that would take the focus from it */}
        <Button variant="primary" class="mt-3 h-11 w-full aria-disabled:opacity-40" disabled={!facts} aria-disabled={making === 'busy'} onClick={() => making !== 'busy' && void make()}>
          {making === 'busy' ? <Spinner class="size-4" /> : <IconPath d={CAMERA} />}
          {t('picture.make')}
        </Button>
      </div>
      <div role="status" class="min-h-16 text-sm">
        {making === 'failed' ? (
          <p class="text-danger">{t('picture.failed')}</p>
        ) : (
          made && (
            <button type="button" class="fade-in flex w-full items-center gap-3 rounded-xl border border-line p-1.5 text-left hover:border-line-strong hover:bg-glass" onClick={() => open(made.id)}>
              <span class="size-12 shrink-0 overflow-hidden rounded-lg">
                <FileThumb fileId={made.id} at={made.current.at} />
              </span>
              <span class="min-w-0 flex-1">
                <span class="block truncate">{baseName(made.path)}</span>
                <span class="block text-xs text-muted">{t('picture.made')}</span>
              </span>
            </button>
          )
        )}
      </div>
    </div>
  );
}

/** While this tab shows, the version chosen stands beside the current one in the view (CompareLine.tsx) */
function CompareTab({ f, viewing, onChange, comparedFailed }: ModelTools) {
  const now = useFileNow(f.id);
  const before = now?.versions.filter((v) => v.at < f.current.at);
  const first = before?.[0]?.at;
  const chosen = before?.find((v) => v.at === viewing.compare?.at);
  const choose = (at: number) => onChange({ compare: { at, split: viewing.compare?.split ?? 0.5 } });
  useEffect(() => {
    if (first !== undefined) choose(first);
    return () => onChange({ compare: undefined });
    // oxlint-disable-next-line react/exhaustive-deps -- the version before, as the tab opens
  }, [first]);
  return (
    <div class="@xl:flex @xl:gap-6">
      <div role="group" aria-label={t('compare.label')} class="scroll-thin -mx-1 flex min-w-0 flex-1 gap-2 overflow-x-auto px-1">
        {before?.map((v, i) => (
          <div key={v.at} class="grid w-24 shrink-0">
            <Choice chosen={v === chosen} onClick={() => choose(v.at)} picture={<FileThumb fileId={f.id} at={v.at} />}>
              {t('compare.back', { n: i + 1 })}
              <span class="block truncate text-[11px] text-muted">
                {formatChanged(v.at)} · {t(v.by === 'model' ? 'compare.byModel' : 'compare.byUser')}
              </span>
            </Choice>
          </div>
        ))}
      </div>
      <div class="mt-3 flex min-h-11 items-center gap-3 @xl:mt-0 [&>button]:pointer-coarse:min-h-11">
        <p role="status" class="min-w-0 flex-1 text-xs text-danger">
          {comparedFailed && t('compare.failed')}
        </p>
        {chosen && <Restore fileId={f.id} at={chosen.at} name={baseName(f.path)} mime={chosen.mime} />}
      </div>
    </div>
  );
}

const METERS = { minimumFractionDigits: 2, maximumFractionDigits: 2 };

function FactsTab({ f, facts }: ModelTools) {
  const rows: [string, string][] = [
    ...(facts
      ? ([
          [t('facts.size'), `${facts.size.map((x) => formatNumber(x, METERS)).join(' × ')} m`],
          [t('facts.triangles'), formatNumber(facts.triangles)],
          [t('facts.vertices'), formatNumber(facts.vertices)],
          [t('facts.materials'), formatNumber(facts.materials)],
          [t('facts.clips'), formatNumber(facts.lengths.length)]
        ] satisfies [string, string][])
      : []),
    [t('facts.file'), `${formatBytes(f.bytes)} · ${typeLabel(f)}`]
  ];
  return (
    <>
      <dl class="grid gap-x-6 text-sm @xl:grid-cols-2">
        {rows.map(([name, value]) => (
          <div key={name} class="flex h-8 items-center justify-between gap-3 border-b border-line">
            <dt class="text-muted">{name}</dt>
            <dd class="tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <div class="-mx-3 pt-1 sm:-mx-4">
        <WebSource f={f} />
      </div>
    </>
  );
}

/** icon: also a button of its own while the drawer is closed; when: only for such a file */
export const TABS = [
  { id: 'style', Body: StyleTab },
  { id: 'light', icon: SUN, Body: LightTab },
  { id: 'sides', Body: SidesTab },
  { id: 'picture', icon: CAMERA, Body: PictureTab },
  { id: 'compare', when: (f: FileEntry) => !!f.previous, Body: CompareTab },
  { id: 'facts', Body: FactsTab }
] as const satisfies { id: string; icon?: string; when?(f: FileEntry): boolean; Body: FunctionComponent<ModelTools> }[];
export type TabId = (typeof TABS)[number]['id'];
