// A 3D model (.glb, .gltf, .blend) in the preview: shown in the sandbox to turn and zoom (state/models.on-use.ts), reaching no
// address whatever Settings → Running code says. A drag in it turns the model: the frame takes it, so it never moves
// the drawer around it; its keys and the buttons over it do the same without a gesture. The controls over it
// (ModelControls.on-use.tsx) are the app's own, which tell the view what is chosen: how it looks here, never the file.
// In the pane beside the chat it can be edited (SceneEdit.on-use.tsx)
import { useSignal } from '@preact/signals';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import type { FileEntry } from '../../../lib/db/catalog';
import type { SandboxPage } from '../../../lib/sandbox/client';
import type { Lost } from '../../../lib/sandbox/blend-view.on-use';
import type { ModelFacts, ViewSaid } from '../../../lib/sandbox/view-3d.on-use';
import type { LightSettings } from '../../../lib/scene/gltf';
import type { ModelPart } from '../../../lib/scene/named-parts';
import type { Play, Viewing } from '../../../lib/scene/view-light';
import { Bone, Button, cx, Icon, IconButton, Later, Placeholder } from '../../../components/ui';
import { InPane } from '../../../components/preview/in-pane';
import { PreviewBar } from '../../../components/preview/Preview';
import { writersOf } from '../../../state/runs';
import { editInPane, moveSheet } from '../../../state/screen/pane';
import { layoutWidth } from '../../../state/screen/ui';
import { SandboxFrame } from '../../../components/SandboxFrame';
import { TranslatedError } from '../../../lib/i18n';
import { downloadFile } from '../state';
import { viewedLight } from '../state/viewed-light';
import { DeleteFileButton, FileName, FileNameMenu, FilePlace, UseInChat } from './common';
import { t } from '../messages';

/** What a model's view needs, loaded when one is first shown */
const loadCode = async () => {
  const [{ modelView, pictureShown }, { ModelControls, pressed }, { choseLight, sceneLit }] = await Promise.all([import('../state/models.on-use'), import('./ModelControls.on-use'), import('../../../lib/scene/view-light')]);
  return { modelView, pictureShown, ModelControls, pressed, choseLight, sceneLit };
};
type Code = Awaited<ReturnType<typeof loadCode>>;
type View = { html: string; page: SandboxPage };
type Loaded = View & { own: LightSettings; clips: string[]; together: boolean; parts: ModelPart[]; traces: boolean; lost: Lost[]; whole?: Promise<Lost[]>; code: Code };

/** The colours of the plain ground, as the view-ground class paints it */
const groundColors = () => {
  const style = getComputedStyle(document.documentElement);
  return ['--ground-1', '--ground-2', '--ground-3'].map((name) => style.getPropertyValue(name).trim());
};

const CANNOT = { failed: () => t('model.failed') };

const still = (clip: Play['clip']): Play => ({ clip, playing: false, time: 0, since: 0 });

export function ModelFile({ f }: { f: FileEntry }) {
  // In the pane beside the chat it can be edited there
  const inPane = useContext(InPane);
  const viewing = useSignal<Viewing>({ play: still(0) });
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // The page of the view: before there is a model for it, where it can get ready meanwhile
  const [view, setView] = useState<View | null>(null);
  // What the view says once its first frame is drawn, or that it cannot show the model
  const [facts, setFacts] = useState<ModelFacts | { failed: () => string } | null>(null);
  const change = (next: Partial<Viewing>) => (viewing.value = { ...viewing.peek(), ...next });
  const frame = useRef<HTMLDivElement>(null);
  // Who waits for a picture of the view
  const taker = useRef<((picture: Blob | null) => void) | null>(null);
  const taken = (picture: Blob | null) => {
    taker.current?.(picture);
    taker.current = null;
  };
  const picture = (size: { width: number; height: number }) =>
    new Promise<Blob | null>((resolve) => {
      taken(null);
      taker.current = resolve;
      change({ picture: size });
    });
  // Loaded again when the model changes, seen as the user chose, its tools as they were; its clips may be others
  const version = f.current.at;
  useEffect(() => {
    const gone = new AbortController();
    let parts: ModelPart[] = [];
    // Its card is given a picture of it once it has those of its materials
    let waits = false;
    const heard = ({ pictureShown, pressed }: Code) => (said: ViewSaid) => {
      if (gone.signal.aborted) return;
      if (said.type === 'shown') {
        setFacts(said.facts);
        // One the user asked for meanwhile goes first: the card's is taken the next time
        if (!waits || said.better) void pictureShown(f, async (size) => (taker.current ? null : picture(size)), gone.signal).catch(() => {});
      } else if (said.type === 'picture') taken(said.picture);
      else if (said.type === 'failed') setFacts(CANNOT);
      else if (said.type === 'pointed') pressed(f, parts, said.node);
      else change({ side: undefined });
    };
    void loadCode()
      .then(async (code) => ({ ...(await code.modelView(f, { label: t('model.view'), ground: groundColors() }, viewing, heard(code), view ? undefined : (early) => !gone.signal.aborted && setView(early))), code }))
      .then(
        (x) => {
          if (gone.signal.aborted) return;
          parts = x.parts;
          waits = !!x.whole;
          void x.whole?.then((lost) => !gone.signal.aborted && setLoaded({ ...x, lost }), () => {});
          change({ play: still(x.together ? 'all' : 0), side: undefined, picture: undefined });
          setFacts(null);
          setView(x);
          setLoaded(x);
        },
        (e: unknown) => !gone.signal.aborted && setFacts(e instanceof TranslatedError ? { failed: () => e.message } : CANNOT)
      );
    return () => {
      gone.abort();
      taken(null);
    };
    // oxlint-disable-next-line react/exhaustive-deps -- the model by its id, path and version
  }, [f.id, f.path, version]);
  // What would write the file waits while an answer that wrote it goes on; how it is looked at does not
  const working = writersOf(f.id).length > 0;
  const edit = () => {
    const { own, code } = loaded ?? {};
    viewedLight.value = own && code?.choseLight(viewing.peek(), own) ? { fileId: f.id, lit: code.sceneLit(viewing.peek(), own) } : null;
    editInPane(true);
  };
  const Controls = loaded?.code.ModelControls;
  const failed = facts && 'failed' in facts ? facts.failed() : undefined;
  const shownFacts = facts && 'failed' in facts ? null : facts;
  return (
    <>
      {inPane ? (
        <PreviewBar
          over
          title={<FileNameMenu f={f} more={layoutWidth.value === 'phone' ? [{ icon: 'chevron-down', label: t('model.fold'), run: () => moveSheet('bar', frame.current) }] : undefined} />}
          actions={
            !failed && (
              <Button class="px-3! text-sm" disabled={working} onClick={edit}>
                <Icon name="edit" />
                {t('model.edit')}
              </Button>
            )
          }
        />
      ) : (
        <PreviewBar
          title={<FileName f={f} />}
          place={<FilePlace f={f} />}
          actions={
            <>
              <UseInChat files={[f]} />
              <IconButton label={t('download')} onClick={() => void downloadFile(f)}>
                <Icon name="download" />
              </IconButton>
              <DeleteFileButton f={f} />
            </>
          }
        />
      )}
      <div ref={frame} class={cx('view-ground group/view relative min-h-0 flex-1 overflow-hidden', !inPane && 'md:rounded-b-[21px]')}>
        {failed ? (
          <p role="alert" class="grid h-full place-items-center px-6 text-center text-sm text-ink">
            {failed}
          </p>
        ) : (
          <>
            {/* Not beside a view that was stopped, which says so in the frame's place */}
            {!facts && (
              <Later>
                <Placeholder class={cx('absolute inset-0 place-items-center', loaded ? 'hidden group-has-[iframe]/view:grid' : 'grid')}>
                  <Bone class="aspect-square h-1/3 rounded-full opacity-40" />
                </Placeholder>
              </Later>
            )}
            {/* The frame's own ground is clear only in the scheme its page has */}
            {view && <SandboxFrame html={view.html} page={view.page} reach="none" title={t('model.view')} class="absolute! inset-0 rounded-none! border-0! bg-transparent! [&_iframe]:[color-scheme:light]" />}
            {loaded && Controls && <Controls f={f} viewing={viewing.value} onChange={change} own={loaded.own} traces={loaded.traces} clips={loaded.clips} together={loaded.together} facts={shownFacts} picture={picture} working={working} parts={loaded.parts} lost={loaded.lost} />}
          </>
        )}
      </div>
    </>
  );
}
