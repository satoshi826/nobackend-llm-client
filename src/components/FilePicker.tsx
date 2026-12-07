// Choosing files already stored (those of the Files tab): to attach to a chat, or as image mode's reference images.
// A filter by name, and the list drawn in batches as it scrolls (it may hold tens of thousands)
import { useContext, useEffect, useState } from 'preact/hooks';
import type { FileEntry, FileKind } from '../lib/db/catalog';
import { listFiles } from '../lib/db/files';
import { extOf } from '../lib/paths';
import { formatBytes, formatDate, formatTime } from '../lib/i18n';
import { filesVersion } from '../state/stored';
import { MediaImage } from './media/Thumb';
import { Bone, EmptyState, Icon, Later, Modal, MoreMark, Placeholder, ScrollArea, SearchField, useBatches } from './ui';
import { t } from './messages';

const BATCH = 100;

/** When a file was last changed: the time today, else the date */
function changed(ts: number): string {
  return new Date(ts).toDateString() === new Date().toDateString() ? formatTime(ts) : formatDate(ts, { year: 'numeric', month: 'numeric', day: 'numeric' });
}

/**
 * A dialog listing the stored files (of one kind, when given). Pressing one picks it and closes the dialog; those in
 * `picked` are shown but cannot be picked again
 */
export function FilePicker({ title, empty, kind, picked, onPick, onClose }: { title: string; empty: string; kind?: FileKind; picked: ReadonlySet<string>; onPick(f: FileEntry): void; onClose(): void }) {
  return (
    <Modal fixed title={title} onClose={onClose}>
      <PickerList empty={empty} kind={kind} picked={picked} onPick={(f) => (onPick(f), onClose())} />
    </Modal>
  );
}

function PickerList({ empty, kind, picked, onPick }: { empty: string; kind?: FileKind; picked: ReadonlySet<string>; onPick(f: FileEntry): void }) {
  const [list, setList] = useState<FileEntry[] | null>(null);
  const [q, setQ] = useState('');
  // Follows every change to the stored files while open
  const version = filesVersion.value;
  useEffect(() => {
    void listFiles().then(setList);
  }, [version]);
  const ql = q.trim().toLowerCase();
  const shown = (list ?? []).filter((f) => (!kind || f.kind === kind) && (!ql || f.path.toLowerCase().includes(ql)));
  const area = useContext(ScrollArea)!;
  const batches = useBatches(shown.length, BATCH, area, [ql, kind]);
  const any = !!list?.some((f) => !kind || f.kind === kind);
  return (
    <>
      <SearchField class="mb-3" placeholder={t('filePicker.filter')} label={t('filePicker.filter')} value={q} onInput={setQ} />
      {!list ? (
        <Later>
          <Placeholder>
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} class="flex items-center gap-2 px-2 py-2">
                <Bone class="size-4 shrink-0" />
                <Bone class="h-3.5 flex-1" style={{ maxWidth: `${45 + ((i * 13) % 30)}%` }} />
                <Bone class="ml-auto h-3 w-28 shrink-0" />
              </div>
            ))}
          </Placeholder>
        </Later>
      ) : shown.length === 0 ? (
        <EmptyState icon={any ? 'search' : 'files'}>{any ? t('filePicker.noMatch') : empty}</EmptyState>
      ) : (
        <ul class="space-y-1">
          {shown.slice(0, batches.limit).map((f) => (
            <li key={f.id}>
              <button
                type="button"
                disabled={picked.has(f.id)}
                class="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-glass disabled:opacity-50"
                onClick={() => onPick(f)}
              >
                {f.kind === 'image' ? (
                  <span class="relative size-8 shrink-0 overflow-hidden rounded-md bg-glass">
                    <MediaImage fileId={f.id} alt="" />
                  </span>
                ) : (
                  <Icon name={f.origin.kind === 'made' ? 'sparkle' : 'upload'} class="size-4 shrink-0 text-muted" />
                )}
                <span class="min-w-0 flex-1 truncate">{f.path}</span>
                <span class="shrink-0 text-xs text-muted tabular-nums">
                  {(extOf(f.path) || 'txt').toUpperCase()} · {formatBytes(f.bytes)} · {changed(f.updatedAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <MoreMark batches={batches} />
    </>
  );
}
