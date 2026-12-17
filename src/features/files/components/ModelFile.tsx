// A 3D model (.glb, .gltf) in the preview: shown in the sandbox to turn and zoom (state/models.on-use.ts), reaching no
// address whatever Settings → Running code says. A drag in it turns the model: the frame takes it, so it never moves
// the drawer around it; its buttons and keys do the same without a gesture. In the pane beside the chat, a .glb can be
// edited there (SceneEdit.on-use.tsx)
import { useContext, useEffect, useState } from 'preact/hooks';
import type { FileEntry } from '../../../lib/db/catalog';
import type { SandboxPage } from '../../../lib/sandbox/client';
import { Button, Icon, IconButton, Spinner } from '../../../components/ui';
import { InPane, PreviewBar } from '../../../components/preview/Preview';
import { editInPane } from '../../../state/pane';
import { SandboxFrame } from '../../../components/SandboxFrame';
import { downloadFile } from '../state';
import { DeleteFileButton, FileName, FilePlace, UseInChat, WebSource } from './common';
import { t } from '../messages';

/**
 * Whether the scene editor can edit the model: a .glb, which it writes back whole (a .gltf names files beside it, which
 * it does not write)
 */
export const editable = (f: FileEntry) => /\.glb$/i.test(f.path);

export function ModelFile({ f }: { f: FileEntry }) {
  // In the pane beside the chat it can be edited there
  const inPane = useContext(InPane);
  const [shown, setShown] = useState<{ html: string; page: SandboxPage } | null>(null);
  const [failed, setFailed] = useState(false);
  // Loaded again when the model changes
  const version = f.current.at;
  useEffect(() => {
    let alive = true;
    setShown(null);
    setFailed(false);
    void import('../state/models.on-use')
      .then((m) =>
        m.modelView(f, { view: t('model.view'), front: t('model.front'), right: t('model.right'), back: t('model.back'), top: t('model.top'), reset: t('model.reset'), failed: t('model.failed') })
      )
      .then(
        (x) => alive && setShown(x),
        () => alive && setFailed(true)
      );
    return () => {
      alive = false;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- the model by its id, path and version
  }, [f.id, f.path, version]);
  return (
    <>
      <PreviewBar
        title={<FileName f={f} />}
        place={<FilePlace f={f} />}
        actions={
          <>
            {inPane && editable(f) && (
              <Button class="text-sm" onClick={() => editInPane(true)}>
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
          <SandboxFrame html={shown.html} page={shown.page} reach="none" title={t('model.view')} class="h-full" />
        ) : (
          <div class="grid h-full place-items-center rounded-xl border border-line text-sm text-muted">{failed ? t('model.failed') : <Spinner class="size-5 text-faint" />}</div>
        )}
      </div>
    </>
  );
}
