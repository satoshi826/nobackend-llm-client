// A 3D model edited in the pane beside the chat, in the scene editor (features/scene-editor), loaded when first
// edited: the editor on the file's session (state/scene-session.on-use.ts), which reads and writes the file
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { FileEntry } from '../../../lib/db/catalog';
import { PreviewBar } from '../../../components/preview/Preview';
import { Button, Icon, Spinner } from '../../../components/ui';
import { currentConv, messages } from '../../../state/conversations';
import { editInPane } from '../../../state/pane';
import { SceneEditor } from '../../scene-editor';
import { modelPathOf } from '../state/attachments';
import { keepPointed, pointAt } from '../state/pointed';
import { dropSession, sceneSession } from '../state/scene-session.on-use';
import { namesOf } from '../../../lib/scene/merge';
import { FileName, FilePlace } from './common';
import { t } from './scene-edit-messages';

/** How long the scene stays unchanged before it is written, in ms */
const SAVE_AFTER = 800;

export function SceneEdit({ f }: { f: FileEntry }) {
  // oxlint-disable-next-line react/exhaustive-deps -- one session for the file shown (the pane draws another file afresh)
  const session = useMemo(() => sceneSession(f.id), []);
  const { store } = session;
  const [ready, setReady] = useState(session.ready);
  const [failed, setFailed] = useState<string | null>(null);

  // Read when shown, and again as another writes a version, once a drag under way ends
  const version = f.current.at;
  const dragging = store.editing.value;
  useEffect(() => {
    if (dragging) return;
    session.read().then(
      () => setReady(true),
      (e: unknown) => {
        dropSession(f.id);
        setFailed(e instanceof Error ? e.message : String(e));
      }
    );
  }, [version, dragging, session, f.id]);

  // Written once the scene rests, and at once when the editor closes
  const scene = store.base.value;
  const selection = store.selection.value;
  useEffect(() => {
    if (ready) session.tell();
  }, [scene, selection, ready, session]);
  useEffect(() => {
    if (!ready) return;
    // What was pointed at in the chat goes with its object
    const { objectIds } = namesOf(scene);
    keepPointed(f.id, (path) => objectIds.has(path));
    const timer = setTimeout(() => void session.write(), SAVE_AFTER);
    return () => clearTimeout(timer);
  }, [scene, ready, session, f.id]);
  useEffect(() => () => session.close(), [session]);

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
          <SceneEditor
            store={store}
            onSave={() => void session.write()}
            chat={{ reaches: () => modelPathOf(currentConv.value.id, messages.value, f.id) !== undefined, point: (objects) => void pointAt(f, objects) }}
          />
        ) : (
          <div class="grid h-full place-items-center">
            <Spinner class="size-5 text-faint" />
          </div>
        )}
      </section>
    </>
  );
}
