// A 3D model edited in the pane beside the chat, in the scene editor (features/scene-editor), loaded when first
// edited: the editor on the file's session (state/scene-session.on-use.ts), which reads and writes the file
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { FileEntry } from '../../../lib/db/catalog';
import { FPS_MAX, FRAMES_MAX, PICTURE_MAX } from '../../../lib/sandbox/shell';
import { PreviewBar } from '../../../components/preview/Preview';
import { Button, Collapse, Icon, IconButton, Spinner } from '../../../components/ui';
import { currentConv, messages } from '../../../state/screen/open';
import { editInPane } from '../../../state/screen/pane';
import { SceneEditor, type SceneEditorProps } from '../../scene-editor';
import { modelPathOf } from '../state/attachments';
import { keepPointed } from '../state/pointed';
import { startVideo, videoHere } from '../state/render';
import { pointAt } from '../state/screen/attach';
import { dropSession, sceneSession } from '../state/scene-session.on-use';
import { viewedLight } from '../state/viewed-light';
import { namesOf } from '../../../lib/scene/merge';
import { FileName, FilePlace } from './common';
import { t } from './scene-edit-messages';

/** How long the scene stays unchanged before it is written, in ms */
const SAVE_AFTER = 800;

export function SceneEdit({ f }: { f: FileEntry }) {
  // oxlint-disable-next-line react/exhaustive-deps -- one session for the file shown (the pane draws another file afresh)
  const session = useMemo(() => sceneSession(f.id), []);
  const { store } = session;
  const video = useMemo(
    (): SceneEditorProps['video'] => ({ most: { frames: FRAMES_MAX, fps: FPS_MAX, side: PICTURE_MAX }, here: videoHere, start: (glb, v) => startVideo(f.id, glb, v) }),
    [f.id]
  );
  const [ready, setReady] = useState(session.ready);
  const [failed, setFailed] = useState<string | null>(null);

  // Read when shown, and again as another writes a version, once an edit under way (a drag, a number typed) ends
  const version = f.current.at;
  const editing = store.editing.value;
  useEffect(() => {
    if (editing) return;
    session.read().then(
      () => setReady(true),
      (e: unknown) => {
        dropSession(f.id);
        setFailed(e instanceof Error ? e.message : String(e));
      }
    );
  }, [version, editing, session, f.id]);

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

  // The light the user looked at the model in is not the scene's until they make it so: a change of theirs like any
  // other, one step of undo
  const viewed = viewedLight.value?.fileId === f.id ? viewedLight.value : null;
  useEffect(() => () => void (viewedLight.value = null), []);
  const takeViewed = () => {
    if (viewed) store.update((s) => ({ ...s, ...viewed.lit }));
    viewedLight.value = null;
  };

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
      <section aria-label={t('model.editLabel')} class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-b-[22px] border-t border-line">
        <Collapse open={ready && !!viewed && !store.locked.value} class="flex items-center gap-2 border-b border-line px-3 py-1 text-xs text-muted">
          <p role="status" class="min-w-0 flex-1">
            {t('model.viewedLight')}
          </p>
          <Button size="dense" variant="outline" onClick={takeViewed}>
            {t('model.useViewedLight')}
          </Button>
          <IconButton size="dense" label={t('model.leaveViewedLight')} onClick={() => (viewedLight.value = null)}>
            <Icon name="x" />
          </IconButton>
        </Collapse>
        <div class="min-h-0 flex-1">
          {failed !== null ? (
            <p class="grid h-full place-items-center px-4 text-center text-sm text-muted">{t('model.editFailed', { reason: failed })}</p>
          ) : ready ? (
            <SceneEditor
              store={store}
              onSave={() => void session.write()}
              video={video}
              chat={{ reaches: () => modelPathOf(currentConv.value.id, messages.value, f.id) !== undefined, point: (objects) => void pointAt(f, objects) }}
            />
          ) : (
            <div class="grid h-full place-items-center">
              <Spinner class="size-5 text-faint" />
            </div>
          )}
        </div>
      </section>
    </>
  );
}
