// A 3D model edited in the pane beside the chat, in the scene editor (features/scene-editor), loaded when first
// edited. The editor reads the working folder's file (a .glb, or a .gltf and the files it names) and writes back what
// the user changes as they go, in the same form: the first
// change after the file was read, or after a message was sent, makes a version, the next ones amend it. A version
// written by someone else (a model) is merged with the user's changes as one step of undo, which takes it back.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { catalogFile, type FileEntry } from '../../../lib/db/catalog';
import * as fdb from '../../../lib/db/files';
import { PreviewBar } from '../../../components/preview/Preview';
import { Button, Chevron, Collapse, Icon, IconButton, Spinner } from '../../../components/ui';
import { formatNumber } from '../../../lib/i18n';
import { changesNote, displayed, type Declined, type Owner } from '../../../lib/scene/merge';
import type { SceneState } from '../../../lib/scene/model';
import { editInPane, sends, setSceneNote } from '../../../state/pane';
import { EditorStore, SceneEditor, valueLabel } from '../../scene-editor';
import { keepPicture, modelFilesOf, saveGltf } from '../state/models.on-use';
import { FileName, FilePlace } from './common';
import { t } from './scene-edit-messages';

/** How long the scene stays unchanged before it is written, in ms */
const SAVE_AFTER = 800;
/** How long the writes rest before the version written gets its picture, in ms */
const PICTURE_AFTER = 3000;

/**
 * Of each file the editor closed: the scene the model last knew, and the version the editor last read or wrote, so an
 * editor opened again on that version goes on from what the model knows
 */
const closed = new Map<string, { since: SceneState | null; at: number }>();
/**
 * The write under way of each file's editor: the version it makes is the editor's own, though another editor of the
 * file (one opened as this one closes) may be drawn with it before the write ends
 */
const writes = new Map<string, Promise<void>>();
// A message sent: the model knows the files as they are then
sends.subscribe(() => closed.clear());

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

  /** A .gltf is written as its JSON and the files it names; a .glb whole */
  const gltf = /\.gltf$/i.test(f.path);
  const write = () => {
    const done = writeScene();
    writes.set(f.id, done.catch(() => {}));
    return done;
  };
  const writeScene = async () => {
    const scene = store.base.peek();
    if (scene === sync.current.clean) return;
    const { amend, at } = sync.current;
    let e: FileEntry;
    if (gltf) {
      const out = await store.saveFiles(f.path.slice(f.path.lastIndexOf('/') + 1));
      if (!out) return;
      e = await saveGltf(f, out.json, out.resources, amend, at);
    } else {
      const blob = await store.save();
      if (!blob) return;
      e = await fdb.setContent(f.id, blob, 'model/gltf-binary', 'user', amend);
    }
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

  // Read when shown. A version another wrote (a model) is merged with what the user changed since the scene the model
  // last knew, once a drag under way ends; the user's values stay where both changed one, and the model's show as
  // declined. What the merge kept of the user's is written back as a version of its own
  const version = f.current.at;
  const dragging = store.editing.value;
  /**
   * The scene the model last knew: as read (or as the editor last closed on this version left it), as it wrote it, or
   * as it was when the user last sent a message
   */
  const since = useRef<SceneState | null>(null);
  const [declined, setDeclined] = useState<readonly Declined[]>([]);
  /**
   * What the user changed since the scene the model last knew, with what is selected, kept for the next message
   * (worked out then): none once a version the editor did not write came since (a model's, written with the editor closed)
   */
  const tell = (selected: readonly string[]) => {
    const before = since.current;
    const after = store.base.peek();
    if (!before || before === after) return setSceneNote(f.id, null);
    setSceneNote(f.id, { path: f.path, note: (name) => (catalogFile(f.id)?.current.at === sync.current.at ? changesNote(name, before, after, selected) : '') });
  };
  useEffect(() => {
    if (version === sync.current.at || dragging) return;
    // Read once a write of an editor of this file ends, as the file then is: a version an editor wrote is not another's
    void (writes.get(f.id) ?? Promise.resolve()).then(() => {
      const now = catalogFile(f.id) ?? f;
      const at = now.current.at;
      if (at === sync.current.at) return;
      const first = sync.current.at === 0;
      sync.current.at = at;
      // Once begun, a read goes through to the store whatever happens meanwhile (a drag begun waits for it as for any)
      return filesOf(now).then(async (files) => {
        if (first) await store.open(files);
        const merged = first ? undefined : await store.merge(files, since.current ?? store.base.peek());
        const error = store.error.peek();
        if (first && error) return setFailed(error.message);
        const kept = first ? closed.get(f.id) : undefined;
        since.current = merged ? merged.theirs : kept?.at === at ? kept.since : store.base.peek();
        if (merged) setDeclined(merged.declined);
        // Merged with nothing of the user's, the scene is the file's
        sync.current = { at, clean: merged && store.base.peek() !== merged.theirs ? null : store.base.peek(), amend: false };
        setReady(true);
        picture();
      });
    }).catch((e: unknown) => setFailed(e instanceof Error ? e.message : String(e)));
    // oxlint-disable-next-line react/exhaustive-deps -- read again only for a new version of this file, once no drag is under way
  }, [version, dragging]);

  // A message sent: what the user changed so far is a version of its own, and the scene the model knows from then
  const sent = sends.value;
  useEffect(() => {
    if (!ready) return;
    void write().then(() => {
      sync.current.amend = false;
      since.current = store.base.peek();
      tell(store.selection.peek().ids);
    });
    // oxlint-disable-next-line react/exhaustive-deps -- on each message sent
  }, [sent]);

  // Written once the scene rests, and at once when the editor closes
  const scene = store.base.value;
  const selection = store.selection.value;
  useEffect(() => {
    if (ready) tell(selection.ids);
    // oxlint-disable-next-line react/exhaustive-deps -- each new scene or selection
  }, [scene, selection, ready]);
  useEffect(() => {
    if (!ready || scene === sync.current.clean) return;
    const timer = setTimeout(() => void write(), SAVE_AFTER);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-deps -- each new scene
  }, [scene, ready]);
  useEffect(
    () => () => {
      clearTimeout(resting.current);
      // Closed, the editor selects nothing
      if (since.current) tell([]);
      const keep = () => closed.set(f.id, { since: since.current, at: sync.current.at });
      keep();
      void write().then(() => (keep(), keepPicture(f.id).catch(() => {})));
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
          <div class="flex h-full flex-col">
            {declined.length > 0 && <DeclinedBar declined={declined} onTake={() => store.takeDeclined(declined)} onClose={() => setDeclined([])} />}
            <div class="min-h-0 flex-1">
              <SceneEditor store={store} onSave={() => void write()} />
            </div>
          </div>
        ) : (
          <div class="grid h-full place-items-center">
            <Spinner class="size-5 text-faint" />
          </div>
        )}
      </section>
    </>
  );
}

/** A value as the editor's panels show it (lib/scene/merge.ts displayed), its numbers in the UI's format */
function shownValue(of: Owner, field: string, v: unknown): string {
  const { value, unit } = displayed(of, field, v);
  const text = (x: unknown): string =>
    typeof x === 'number' ? `${formatNumber(x)}${unit === 'mm' ? ' mm' : (unit ?? '')}` : Array.isArray(x) ? `[${x.map(text).join(', ')}]` : typeof x === 'string' ? x : JSON.stringify(x);
  return text(value);
}

/** The model's changes not made because the user changed the same values: each, and a way to make them after all */
function DeclinedBar({ declined, onTake, onClose }: { declined: readonly Declined[]; onTake(): void; onClose(): void }) {
  const [open, setOpen] = useState(false);
  const takeable = declined.some((d) => d.value);
  return (
    <div role="status" class="shrink-0 border-b border-line bg-glass px-3 py-2 text-sm">
      <div class="flex items-start gap-2">
        <button type="button" class="flex min-w-0 flex-1 items-start gap-1.5 py-1 text-left text-ink" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="info" class="mt-0.5 size-4 shrink-0 text-muted" />
          <span class="min-w-0">{t(declined.length === 1 ? 'model.declinedOne' : 'model.declinedMany', { n: formatNumber(declined.length) })}</span>
          <Chevron open={open} class="mt-0.5 shrink-0" />
        </button>
        <IconButton label={t('model.dismissDeclined')} onClick={onClose}>
          <Icon name="x" />
        </IconButton>
      </div>
      <Collapse open={open}>
        <ul class="ml-5.5 space-y-0.5 pb-1 text-xs text-muted">
          {declined.map((d) => (
            <li key={`${d.of.kind}:${d.of.name ?? ''}|${d.field}`}>
              {d.field === 'removed'
                ? t(d.mine === 'removed' ? 'model.declinedRemoved' : 'model.declinedKept', { what: valueLabel(d.of, d.field) })
                : t('model.declinedRow', { what: valueLabel(d.of, d.field), mine: shownValue(d.of, d.field, d.mine), theirs: shownValue(d.of, d.field, d.theirs) })}
            </li>
          ))}
        </ul>
      </Collapse>
      {takeable && (
        <Button variant="outline" class="mt-1 mb-0.5 ml-5.5" onClick={() => (onTake(), onClose())}>
          {t('model.takeDeclined')}
        </Button>
      )}
    </div>
  );
}
