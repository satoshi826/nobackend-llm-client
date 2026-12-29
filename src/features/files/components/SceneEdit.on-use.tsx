// A 3D model edited in the pane beside the chat, in the scene editor (features/scene-editor), loaded when first
// edited: the editor on the file's session (state/scene-session.on-use.ts), which reads the file, and writes it when the
// user saves; leaving it with something unsaved asks first (components/preview/unsaved.ts)
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { Untaken } from '../../../lib/sandbox/blend-view.on-use';
import type { FileEntry } from '../../../lib/db/catalog';
import { FPS_MAX, FRAMES_MAX, PICTURE_MAX } from '../../../lib/sandbox/shell';
import { PreviewBar } from '../../../components/preview/Preview';
import { askBeforeUnload, mayLeave, useUnsaved } from '../../../components/preview/unsaved';
import { Button, Collapse, Icon, IconButton, Spinner } from '../../../components/ui';
import { currentConv, messages } from '../../../state/screen/open';
import { editInPane } from '../../../state/screen/pane';
import { showToast } from '../../../state/toast';
import { SceneEditor, type SceneEditorProps } from '../../scene-editor';
import { modelPathOf } from '../state/attachments';
import { keepPointed } from '../state/pointed';
import { startVideo, videoHere } from '../state/render';
import { pointAt } from '../state/screen/attach';
import { anyUnsaved, dropSession, sceneSession } from '../state/scene-session.on-use';
import { unsavedScene } from '../state/unsaved-scene';
import { viewedLight } from '../state/viewed-light';
import { formatList } from '../../../lib/i18n';
import { namesOf } from '../../../lib/scene/merge';
import { FileName, FilePlace } from './common';
import { SaveButton, useSaveKeys } from './SaveButton';
import { t } from './scene-edit-messages';

// Kept in its session, a scene stays unsaved also while another screen is shown
askBeforeUnload(anyUnsaved);

/** What a .blend could not take of the scene when it was saved, by what it is */
const UNTAKEN: Record<Untaken['what'], (name: string) => string> = {
  mesh: (name) => t('untaken.mesh', { name }),
  added: () => t('untaken.added'),
  copy: (name) => t('untaken.copy', { name }),
  place: (name) => t('untaken.place', { name }),
  material: (name) => t('untaken.material', { name }),
  motion: (name) => t('untaken.motion', { name })
};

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
  }, [scene, ready, f.id]);
  useEffect(() => () => session.close(), [session]);

  const unsaved = session.unsaved.value;
  const untaken = session.untaken.value;
  const [saving, setSaving] = useState(false);
  const save = async () => {
    // A number being typed is part of what is saved
    if (store.typing.peek() && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setSaving(true);
    if (await session.save()) showToast(t('model.saved'));
    setSaving(false);
  };
  useSaveKeys(() => void save());
  useUnsaved(() => session.unsaved.peek(), () => session.discard());
  useEffect(() => {
    unsavedScene.value = unsaved ? { fileId: f.id, save: () => void save() } : null;
    return () => void (unsavedScene.value = null);
    // oxlint-disable-next-line react/exhaustive-deps -- save reads nothing of a drawing
  }, [unsaved, f.id]);
  // oxlint-disable-next-line react/exhaustive-deps -- save reads nothing of a drawing
  const file = useMemo((): SceneEditorProps['file'] => ({ unsaved: session.unsaved, save: () => void save(), mayLeave: () => mayLeave('pane') }), []);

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
          <>
            <SaveButton saving={saving} disabled={!unsaved} onSave={() => void save()} />
            <Button class="text-sm" onClick={() => void mayLeave('pane').then((left) => left && editInPane(false))}>
              {t('model.editDone')}
            </Button>
          </>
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
        <Collapse open={ready && untaken.length > 0} class="flex items-start gap-2 border-b border-line px-3 py-1 text-xs text-muted">
          <p role="status" class="scroll-thin max-h-20 min-w-0 flex-1 overflow-y-auto py-1.5 [overflow-wrap:anywhere]">
            {untaken.length > 0 && t('untaken.list', { changes: formatList(untaken.map(({ what, name }) => UNTAKEN[what](name))) })}
          </p>
          <IconButton size="dense" label={t('untaken.close')} onClick={() => (session.untaken.value = [])}>
            <Icon name="x" />
          </IconButton>
        </Collapse>
        <div class="min-h-0 flex-1">
          {failed !== null ? (
            <p class="grid h-full place-items-center px-4 text-center text-sm text-muted">{t('model.editFailed', { reason: failed })}</p>
          ) : ready ? (
            <SceneEditor
              store={store}
              file={file}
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
