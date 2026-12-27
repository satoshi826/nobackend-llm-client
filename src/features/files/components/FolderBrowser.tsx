// Choosing a folder by looking through them, as in the Files tab: where entries are moved to, and a chat's working
// folder. A folder pressed opens; the button at the bottom takes the open one. A search lists every folder it finds, by
// its path
import { createPortal } from 'preact/compat';
import { useMemo, useRef, useState } from 'preact/hooks';
import { baseName, folderOf, isInside, pathKey } from '../../../lib/paths';
import { formatList, formatNumber } from '../../../lib/i18n';
import { Button, EmptyState, Icon, Modal, MoreMark, SearchField, TextField, cx, useBatches } from '../../../components/ui';
import { t as tc } from '../../../components/messages';
import { foldersIn } from '../filer/items';
import { useFilerItems } from '../filer/use-items';
import { createFolder, folderList } from '../state';
import { t } from '../messages';

/** Folders drawn at first, and added as the list scrolls near its end */
const BATCH = 100;
/** Files of the open folder named at its end */
const NAMED = 3;

const TILE = 'flex min-w-0 items-center gap-2 rounded-xl border border-line bg-glass px-3 py-2.5 text-left text-sm hover:border-line-strong';

export function FolderBrowser({ title, start = '', recent = [], without = [], none, take, onPick, onClose }: {
  title: string;
  /** The folder open at first ('' is the top) */
  start?: string;
  /** Folders used last, shown over the top's */
  recent?: string[];
  /** Folders not to choose, with all in them (they are what is moved) */
  without?: string[];
  /** What the button says where the open folder is no choice */
  none: string;
  /** What it says for the open folder; undefined where it is no choice */
  take(folder: string): string | undefined;
  onPick(folder: string): void;
  onClose(): void;
}) {
  const [at, setAt] = useState(start);
  const [q, setQ] = useState('');
  const [name, setName] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const items = useFilerItems();
  const dirs = folderList.value;
  const [out] = useState(without);
  const allowed = useMemo(() => dirs.filter((d) => !out.some((w) => isInside(d.path, w) || d.path === w)), [dirs, out]);
  const query = pathKey(q.trim());
  const shown = useMemo(
    () =>
      query
        ? allowed.map((d) => d.path).filter((p) => pathKey(p).includes(query)).sort((a, b) => a.localeCompare(b))
        : foldersIn(allowed, [], at).map((f) => f.path).sort((a, b) => a.localeCompare(b)),
    [allowed, at, query]
  );
  const files = useMemo(() => (items ?? []).filter((i) => pathKey(folderOf(i.name)) === pathKey(at)), [items, at]);
  const batches = useBatches(shown.length, BATCH, area, [at, query]);
  const open = (path: string) => {
    setAt(path);
    setQ('');
    setName(null);
    if (area.current) area.current.scrollTop = 0;
  };
  const parts = at.split('/').filter(Boolean);
  const label = take(at);
  const known = recent.filter((p) => allowed.some((d) => d.path === p));
  const tile = (path: string, text: string, inside?: string) => (
    <button key={path} type="button" class={cx(TILE, 'w-full')} onClick={() => open(path)}>
      <Icon name="folder" class="size-4 shrink-0 text-muted" />
      <span class="min-w-0 flex-1">
        <span class="block truncate">{text}</span>
        {inside && <span class="block truncate text-xs text-muted">{inside}</span>}
      </span>
      <Icon name="chevron-right" class="size-3.5 shrink-0 text-faint" />
    </button>
  );
  return createPortal(
    <Modal fixed bare title={title} onClose={onClose}>
      <div class="px-5 pt-4">
        <SearchField placeholder={t('workDir.search')} label={t('workDir.search')} value={q} onInput={setQ} />
      </div>
      <div ref={area} class="scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {!query && !at && known.length > 0 && (
          <section>
            <h3 class="mb-1.5 text-xs text-muted">{t('browse.recent')}</h3>
            <div class="grid grid-cols-2 gap-2">{known.map((p) => tile(p, baseName(p.slice(0, -1)), folderOf(p.slice(0, -1)).slice(0, -1)))}</div>
          </section>
        )}
        <section>
          {!query && (
            <nav class="mb-2 flex min-w-0 flex-wrap items-center gap-0.5 text-sm text-muted" aria-label={t('folder.path')}>
              {['', ...parts].map((p, i) => {
                const path = parts.slice(0, i).map((x) => `${x}/`).join('');
                const last = i === parts.length;
                return (
                  <span key={path} class="flex min-w-0 items-center gap-0.5">
                    {i > 0 && <Icon name="chevron-right" class="size-3.5 shrink-0 text-faint" />}
                    <button type="button" aria-current={last ? 'page' : undefined} class={cx('truncate rounded-md px-1.5 py-1', last ? 'font-medium text-ink-strong' : 'hover:bg-glass-strong hover:text-ink')} onClick={() => open(path)}>
                      {p || t('folder.top')}
                    </button>
                  </span>
                );
              })}
            </nav>
          )}
          <div class={cx('grid gap-2', !query && 'grid-cols-2')}>
            {shown.slice(0, batches.limit).map((p) => tile(p, query ? p.slice(0, -1) : baseName(p.slice(0, -1))))}
            {!query && name === null && (
              <button type="button" class={cx(TILE, 'border-dashed bg-transparent text-muted hover:text-ink')} onClick={() => setName('')}>
                <Icon name="folder-plus" class="size-4 shrink-0" />
                <span class="truncate">{t('folder.new')}</span>
              </button>
            )}
          </div>
          {!query && name !== null && (
            <form
              class="mt-2 flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim()) void createFolder(at, name).then((path) => path && open(path));
              }}
            >
              <TextField class="min-w-0 flex-1" value={name} autoFocus aria-label={t('folder.newLabel')} placeholder={t('folder.newLabel')} onInput={(e) => setName(e.currentTarget.value)} />
              <Button variant="primary" type="submit" disabled={!name.trim()}>
                {t('workDir.make')}
              </Button>
            </form>
          )}
          <MoreMark batches={batches} />
          {query && !shown.length && <EmptyState icon="search">{tc('side.notFound')}</EmptyState>}
        </section>
        {!query && at && files.length > 0 && (
          <p class="text-xs text-muted">
            {t(files.length > NAMED ? 'browse.filesMore' : 'browse.files', { names: formatList(files.slice(0, NAMED).map((f) => baseName(f.name))), n: formatNumber(files.length - NAMED) })}
          </p>
        )}
      </div>
      <div class="border-t border-line p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {/* Not while a folder is named or made: the open one is still the folder around it */}
        <Button variant="primary" class="w-full justify-center" disabled={!label || !!query || !!name?.trim()} onClick={() => onPick(at)}>
          <span class="truncate">{label ?? none}</span>
        </Button>
      </div>
    </Modal>,
    document.body
  );
}
