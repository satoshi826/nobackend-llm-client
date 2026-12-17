// A 3D model edited in the pane beside the chat, in the scene editor (features/scene-editor), loaded when first
// edited. The editor reads the working folder's file and writes back what the user changes as they go: the first
// change after the file was read makes a version, the next ones amend it. A version written by someone else (a model)
// is read again as one step of undo, which takes it back.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { FileEntry } from '../../../lib/db/catalog';
import * as fdb from '../../../lib/db/files';
import { PreviewBar } from '../../../components/preview/Preview';
import { Button, Icon, Spinner } from '../../../components/ui';
import { editInPane } from '../../../state/pane';
import { EditorStore, SceneEditor } from '../../scene-editor';
import { keepPicture, modelFilesOf } from '../state/models.on-use';
import { FileName, FilePlace } from './common';
import { t } from '../messages';

/** How long the scene stays unchanged before it is written, in ms */
const SAVE_AFTER = 800;
/** How long the writes rest before the version written gets its picture, in ms */
const PICTURE_AFTER = 3000;

/** The model and the files it names, as the editor opens them */
async function filesOf(f: FileEntry): Promise<File[]> {
  const { files } = await modelFilesOf(f);
  return Object.entries(files).map(([name, data]) => new File([data], name));
}

export function SceneEdit({ f }: { f: FileEntry }) {
  // oxlint-disable-next-line react/exhaustive-deps -- one store for the file shown (the pane draws another file afresh)
  const store = useMemo(() => new EditorStore(), []);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  /** The version last read or written here, the scene as it then was, and whether the next write amends it */
  const sync = useRef<{ at: number; clean: unknown; amend: boolean }>({ at: 0, clean: null, amend: false });

  const write = async () => {
    const scene = store.base.peek();
    if (scene === sync.current.clean) return;
    const blob = await store.save();
    if (!blob) return;
    const e = await fdb.setContent(f.id, blob, 'model/gltf-binary', 'user', sync.current.amend);
    sync.current = { at: e.current.at, clean: scene, amend: true };
    picture();
  };
  // Each version the editor reads or writes keeps a picture of it, so a card showing it has one: made once the
  // writes rest, not for each
  const resting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const picture = () => {
    clearTimeout(resting.current);
    resting.current = setTimeout(() => void keepPicture(f.id).catch(() => {}), PICTURE_AFTER);
  };

  // Read when shown, and again when another wrote it
  const version = f.current.at;
  useEffect(() => {
    if (version === sync.current.at) return;
    const first = sync.current.at === 0;
    sync.current.at = version;
    let alive = true;
    void filesOf(f)
      .then(async (files) => {
        await (first ? store.open(files) : store.reload(files));
        if (!alive) return;
        const error = store.error.peek();
        if (first && error) return setFailed(error.message);
        sync.current = { at: version, clean: store.base.peek(), amend: false };
        setReady(true);
        picture();
      })
      .catch((e: unknown) => alive && setFailed(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- read again only for a new version of this file
  }, [version]);

  // Written once the scene rests, and at once when the editor closes
  const scene = store.base.value;
  useEffect(() => {
    if (!ready || scene === sync.current.clean) return;
    const timer = setTimeout(() => void write(), SAVE_AFTER);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-deps -- each new scene
  }, [scene, ready]);
  useEffect(
    () => () => {
      clearTimeout(resting.current);
      void write().then(() => keepPicture(f.id).catch(() => {}));
    },
    // oxlint-disable-next-line react/exhaustive-deps -- on leaving only
    []
  );

  return (
    <>
      <PreviewBar
        title={<FileName f={f} />}
        place={<FilePlace f={f} />}
        actions={
          <Button class="text-sm" onClick={() => editInPane(false)}>
            <Icon name="check" />
            {t('model.editDone')}
          </Button>
        }
      />
      <section aria-label={t('model.editLabel')} class="min-h-0 flex-1 overflow-hidden rounded-b-[22px] border-t border-line">
        {failed !== null ? (
          <p class="grid h-full place-items-center px-4 text-center text-sm text-muted">{t('model.editFailed', { reason: failed })}</p>
        ) : ready ? (
          <SceneEditor store={store} onSave={() => void write()} />
        ) : (
          <div class="grid h-full place-items-center">
            <Spinner class="size-5 text-faint" />
          </div>
        )}
      </section>
    </>
  );
}
