// A 3D model (.glb, .gltf) in the preview: shown in the sandbox to turn and zoom (state/models.on-use.ts), reaching no
// address whatever Settings → Running code says. A drag in it turns the model: the frame takes it, so it never moves
// the drawer around it; its keys and the buttons over it do the same without a gesture. The controls over it
// (ModelControls.on-use.tsx) are the app's own, which tell the view what is chosen: how it looks here, never the file.
// In the pane beside the chat it can be edited (SceneEdit.on-use.tsx)
import { useSignal } from '@preact/signals';
import { useContext, useEffect, useState } from 'preact/hooks';
import type { FileEntry } from '../../../lib/db/catalog';
import type { SandboxPage } from '../../../lib/sandbox/client';
import type { LightSettings } from '../../../lib/scene/gltf';
import type { Viewing } from '../../../lib/scene/view-light';
import { Button, Icon, IconButton, Spinner } from '../../../components/ui';
import { InPane, PreviewBar } from '../../../components/preview/Preview';
import { editInPane } from '../../../state/screen/pane';
import { SandboxFrame } from '../../../components/SandboxFrame';
import { downloadFile } from '../state';
import { viewedLight } from '../state/viewed-light';
import { DeleteFileButton, FileName, FilePlace, UseInChat, WebSource } from './common';
import { t } from '../messages';

/** Whether the scene editor can edit the model: a .glb, which it writes back whole, or a .gltf, with the files it names */
export const editable = (f: FileEntry) => /\.gl(b|tf)$/i.test(f.path);

/** What a model's view needs, loaded when one is first shown */
const loadParts = async () => {
  const [{ modelView }, { ModelControls }, { choseLight, sceneLit }] = await Promise.all([import('../state/models.on-use'), import('./ModelControls.on-use'), import('../../../lib/scene/view-light')]);
  return { modelView, ModelControls, choseLight, sceneLit };
};
type Parts = Awaited<ReturnType<typeof loadParts>>;

export function ModelFile({ f }: { f: FileEntry }) {
  // In the pane beside the chat it can be edited there
  const inPane = useContext(InPane);
  const viewing = useSignal<Viewing>({ play: { clip: 0, playing: false } });
  const [shown, setShown] = useState<{ html: string; page: SandboxPage; own: LightSettings; clips: string[]; together: boolean; parts: Parts } | null>(null);
  const [failed, setFailed] = useState(false);
  // Loaded again when the model changes, seen as the user chose; its clips may be others
  const version = f.current.at;
  useEffect(() => {
    let alive = true;
    setShown(null);
    setFailed(false);
    viewing.value = { ...viewing.peek(), play: { clip: 0, playing: false }, side: undefined };
    void loadParts()
      .then(async (parts) => ({ ...(await parts.modelView(f, { view: t('model.view'), failed: t('model.failed') }, viewing)), parts }))
      .then(
        (x) => {
          if (!alive) return;
          if (x.together) viewing.value = { ...viewing.peek(), play: { clip: 'all', playing: false } };
          setShown(x);
        },
        () => alive && setFailed(true)
      );
    return () => {
      alive = false;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- the model by its id, path and version
  }, [f.id, f.path, version]);
  const edit = () => {
    const { own, parts } = shown ?? {};
    viewedLight.value = own && parts?.choseLight(viewing.peek(), own) ? { fileId: f.id, lit: parts.sceneLit(viewing.peek(), own) } : null;
    editInPane(true);
  };
  return (
    <>
      <PreviewBar
        title={<FileName f={f} />}
        place={<FilePlace f={f} />}
        actions={
          <>
            {inPane && editable(f) && (
              <Button class="text-sm" onClick={edit}>
                <Icon name="edit" />
                {t('model.edit')}
              </Button>
            )}
            <UseInChat files={[f]} />
            <IconButton label={t('download')} onClick={() => void downloadFile(f)}>
              <Icon name="download" />
            </IconButton>
            <DeleteFileButton f={f} />
          </>
        }
      />
      <WebSource f={f} />
      <div class="min-h-0 flex-1 px-2 pb-2 sm:px-3 sm:pb-3">
        {shown ? (
          <div class="relative h-full [container-type:size]">
            <SandboxFrame html={shown.html} page={shown.page} reach="none" title={t('model.view')} class="h-full bg-sunken!" />
            <shown.parts.ModelControls viewing={viewing} onChange={(next) => (viewing.value = { ...viewing.peek(), ...next })} own={shown.own} clips={shown.clips} together={shown.together} />
          </div>
        ) : (
          <div class="grid h-full place-items-center rounded-xl border border-line text-sm text-muted">{failed ? t('model.failed') : <Spinner class="size-5 text-faint" />}</div>
        )}
      </div>
    </>
  );
}
