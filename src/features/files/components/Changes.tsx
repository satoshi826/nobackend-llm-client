// Files in answers, at a version: the list of the files an answer made or changed (changes.ts), each with what changed
// and a way back to that point while its version is kept; and a link to a file in an answer's text, shown as a card of
// what the file looked like then when it is alone in its paragraph. Loaded when an answer first shows either;
// precached, as a conversation shows its answers offline too
import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { FileEntry } from '../../../lib/db/catalog';
import { getFile, listVersions, readPicture, readVersion, setContent } from '../../../lib/db/files';
import type { Version } from '../../../lib/vfs/versions';
import { lineDiff } from '../../../lib/diff';
import { formatBytes, formatNumber } from '../../../lib/i18n';
import { messageOf } from '../../../lib/parse';
import { isModel } from '../../../lib/sandbox/view-3d-options';
import { Diff } from '../../../components/Diff';
import { Badge, Bone, Button, Chevron, Collapse, cx, Icon, Spinner, type IconName } from '../../../components/ui';
import { openPane } from '../../../state/screen/pane';
import { filesVersion } from '../../../state/stored';
import { showToast } from '../../../state/toast';
import type { FileChange } from '../tools';
import type { FileLinkProps } from '../../../components/extensions';
import { conversations } from '../../../state/conversations';
import { writersOf } from '../../../state/runs';
import { messages, messagesById } from '../../../state/screen/open';
import { namedFile } from '../state';
import { shownVersion } from '../changes';
import { t } from '../messages';

/** Texts longer than this together are not compared line by line (the comparison would hold up the page) */
const COMPARED_CHARS = 500_000;

/** How a file's change is shown: a text's lines, a page's or a model's picture, an image before and after, or sizes */
type Kind = 'text' | 'page' | 'model' | 'image' | 'other';
const kindOf = (f: FileEntry): Kind => (isModel(f.path) ? 'model' : f.kind === 'image' ? 'image' : f.kind !== 'text' ? 'other' : /\.html?$/i.test(f.path) ? 'page' : 'text');
const ICONS: Record<Kind, IconName> = { text: 'file', page: 'globe', model: 'grid', image: 'image', other: 'archive' };

/** The files an answer made or changed, a row each: what changed (opened: its lines, an image before and after) and a way back */
export function ChangeList({ changes }: { changes: FileChange[] }) {
  return (
    <ul class="divide-y divide-line" aria-label={t('change.list')}>
      {changes.map((c) => (
        <li key={c.fileId}>
          <ChangeRow c={c} />
        </li>
      ))}
    </ul>
  );
}

/** The file as it is now (null: deleted) and its versions kept, read again after any change of the Files tab */
export function useFileNow(id: string): { file: FileEntry | null; versions: Version[] } | undefined {
  const [now, setNow] = useState<{ file: FileEntry | null; versions: Version[] } | undefined>(undefined);
  const v = filesVersion.value;
  useEffect(() => {
    let alive = true;
    void Promise.all([getFile(id), listVersions(id)]).then(
      ([file, versions]) => alive && setNow({ file: file ?? null, versions }),
      () => {}
    );
    return () => {
      alive = false;
    };
  }, [id, v]);
  return now;
}

/** The two versions' contents, read once while they are kept (a version never changes) */
function useContents(c: Pick<FileChange, 'fileId' | 'before' | 'after'>, kept: boolean): { before?: string | Blob; after?: string | Blob } | undefined {
  const [got, setGot] = useState<{ before?: string | Blob; after?: string | Blob } | undefined>(undefined);
  useEffect(() => {
    if (!kept) return;
    let alive = true;
    void Promise.all([c.before === undefined ? undefined : readVersion(c.fileId, c.before), readVersion(c.fileId, c.after)]).then(
      ([before, after]) => alive && setGot({ before, after }),
      () => {}
    );
    return () => {
      alive = false;
    };
  }, [c.fileId, c.before, c.after, kept]);
  return got;
}

/** An object URL of a blob while it is shown */
function useUrl(blob: Blob | undefined): string | undefined {
  const url = useMemo(() => (blob ? URL.createObjectURL(blob) : undefined), [blob]);
  useEffect(() => () => url && URL.revokeObjectURL(url), [url]);
  return url;
}

/** The picture of the view of a version (a page's, a model's), when one was taken; looked for again after changes */
function usePicture(fileId: string, at: number | undefined, wanted: boolean): Blob | undefined {
  const [picture, setPicture] = useState<Blob | undefined>(undefined);
  const v = filesVersion.value;
  useEffect(() => {
    if (!wanted || at === undefined) return;
    let alive = true;
    void readPicture(fileId, at).then(
      (p) => alive && p && setPicture(p),
      () => {}
    );
    return () => {
      alive = false;
    };
  }, [fileId, at, wanted, v]);
  return picture;
}

/** Whether the version `at` is the file's current one, or holds the same content */
function isCurrentIn(now: { file: FileEntry | null; versions: Version[] } | undefined, at: number): boolean {
  const file = now?.file;
  if (!file) return false;
  const current = now.versions.find((v) => v.at === file.current.at);
  const shown = now.versions.find((v) => v.at === at);
  return at === file.current.at || (!!shown?.key && shown.key === current?.key);
}

function Deleted({ name }: { name: string }) {
  return (
    <div class="flex items-center gap-2 px-3 py-2 text-sm text-muted">
      <Icon name="file" class="size-4 shrink-0" />
      <span class="min-w-0 flex-1 truncate">{name}</span>
      <span class="shrink-0 text-xs">{t('msg.fileDeleted')}</span>
    </div>
  );
}

function ChangeRow({ c }: { c: FileChange }) {
  const now = useFileNow(c.fileId);
  const file = now?.file;
  const kind = file ? kindOf(file) : 'other';
  const row = (at: number | undefined) => (at === undefined ? undefined : now?.versions.find((v) => v.at === at));
  const after = row(c.after);
  const isCurrent = isCurrentIn(now, c.after);
  const contents = useContents(c, !!after && kind !== 'model' && kind !== 'other');
  const what = useWhat(c, kind, row(c.before), after, contents);
  const [open, setOpen] = useState(false);
  const name = file?.path ?? c.name;
  if (now && !file) return <Deleted name={c.name} />;
  const line = <span class="min-w-0 truncate tabular-nums">{what.line}</span>;
  return (
    <div class="px-3 py-1.5 text-xs">
      <div class="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
        <button type="button" class="flex min-w-0 items-center gap-1.5 rounded-md text-left hover:text-ink-strong" aria-label={t('change.open', { name })} onClick={() => openPane(c.fileId)}>
          <Icon name={ICONS[kind]} class="size-3.5 shrink-0 text-muted" />
          <span class="min-w-0 truncate text-sm text-ink" data-tip={name}>
            {name}
          </span>
        </button>
        {what.detail ? (
          <button type="button" class="flex min-w-0 items-center gap-1 rounded-md text-muted hover:text-ink" aria-expanded={open} onClick={() => setOpen(!open)}>
            {line}
            <Chevron open={open} />
          </button>
        ) : (
          what.line && <span class="text-muted">{line}</span>
        )}
        <span class="ml-auto flex max-w-full items-center gap-2 text-right">
          {isCurrent ? <Badge>{t('change.current')}</Badge> : now && after && <CardRestore class="flex-row-reverse" fileId={c.fileId} at={c.after} name={name} mime={after.mime} />}
        </span>
      </div>
      {now && !after && <p class="text-muted">{t('change.gone')}</p>}
      {what.detail && (
        <Collapse open={open} class="pt-1.5 pb-1">
          {what.detail}
        </Collapse>
      )}
    </div>
  );
}

/**
 * The card a link to a file in an answer's text shows: what the file looked like at the version the answer left it at
 * (`at`; undefined: as it is now), what the link calls it, and a way back to that point while that version is kept
 */
export function FileShown({ fileId, at, label }: { fileId: string; at: number | undefined; label: string }) {
  const now = useFileNow(fileId);
  const file = now?.file;
  const kind = file ? kindOf(file) : 'other';
  const shown = at ?? file?.current.at;
  const version = shown === undefined ? undefined : now?.versions.find((v) => v.at === shown);
  const isCurrent = shown !== undefined && isCurrentIn(now, shown);
  const image = useContents({ fileId, after: shown ?? 0 }, kind === 'image' && !!version)?.after;
  const picture = useUrl(usePicture(fileId, shown, !!version && (kind === 'page' || kind === 'model')));
  if (!now) return <Bone class="h-[84px] rounded-xl" />;
  if (!file)
    return (
      <div class="rounded-xl border border-line">
        <Deleted name={label} />
      </div>
    );
  const name = file.path;
  return (
    <div class={cx('flex gap-3 rounded-xl border bg-glass p-2', isCurrent ? 'border-line-strong' : 'border-line')}>
      <Visual kind={kind} name={name} picture={picture} image={image} onOpen={() => openPane(fileId)} />
      <div class="flex min-w-0 flex-1 flex-col items-start gap-1">
        <div class="flex w-full min-w-0 items-center gap-2">
          <span class="min-w-0 truncate text-sm font-medium text-ink-strong">{label}</span>
          {isCurrent && <Badge>{t('change.current')}</Badge>}
        </div>
        <span class="max-w-full truncate text-xs text-muted" data-tip={name}>
          {name}
        </span>
        {!isCurrent && (version ? <CardRestore fileId={fileId} at={version.at} name={name} mime={version.mime} /> : <p class="text-xs text-muted">{t('change.gone')}</p>)}
      </div>
    </div>
  );
}

/**
 * A link in an answer's text to a file (its path, as the model names files): alone in its paragraph, a card of the
 * file at the version the answer left it at; in a sentence, a link that opens it; as its text when it names no file
 */
export function FileLink({ path, label, messageId, alone }: FileLinkProps) {
  const m = messagesById.value.get(messageId);
  const conv = conversations.value.find((c) => c.id === m?.conversationId);
  const [file, setFile] = useState<FileEntry | null | undefined>(undefined);
  const v = filesVersion.value;
  useEffect(() => {
    if (!conv) return setFile(null);
    let alive = true;
    void namedFile(conv, messages.peek(), path).then((f) => alive && setFile(f ?? null));
    return () => {
      alive = false;
    };
  }, [conv, path, v]);
  if (file === undefined && alone) return <Bone class="h-[84px] rounded-xl" />;
  if (!file) return alone ? <p>{label}</p> : <>{label}</>;
  if (!alone)
    return (
      <button type="button" class="text-accent-text underline underline-offset-2 hover:text-ink-strong" data-tip={file.path} onClick={() => openPane(file.id)}>
        {label}
      </button>
    );
  const all = messages.value;
  const upTo = all.slice(0, all.findIndex((x) => x.id === messageId) + 1);
  return (
    <div class="my-2">
      <FileShown fileId={file.id} at={shownVersion(upTo, file.id)} label={label} />
    </div>
  );
}

/** What a file looked like at a version, filling its box: an image itself, a page's or a model's picture, else its kind's icon */
export function FileThumb({ fileId, at }: { fileId: string; at: number }) {
  const now = useFileNow(fileId);
  const kind = now?.file ? kindOf(now.file) : 'other';
  const kept = !!now?.versions.some((v) => v.at === at);
  const image = useContents({ fileId, after: at }, kind === 'image' && kept)?.after;
  const imageUrl = useUrl(image instanceof Blob ? image : undefined);
  const picture = useUrl(usePicture(fileId, at, kept && (kind === 'page' || kind === 'model')));
  const src = picture ?? imageUrl;
  return src ? <img src={src} alt="" class="size-full object-cover" /> : <Icon name={ICONS[kind]} class="size-6 text-muted" />;
}

/** What the card shows of the file: an image itself, a page's or a model's picture, else its kind's icon; it opens the file */
function Visual({ kind, name, picture, image, onOpen }: { kind: Kind; name: string; picture?: string; image?: string | Blob; onOpen(): void }) {
  const imageUrl = useUrl(image instanceof Blob ? image : undefined);
  const src = picture ?? imageUrl;
  const big = kind === 'image' || kind === 'page' || kind === 'model';
  return (
    <button
      type="button"
      class={cx('grid shrink-0 place-items-center overflow-hidden rounded-lg border border-line bg-glass-strong hover:border-line-strong', big ? 'h-[66px] w-[88px]' : 'size-10')}
      aria-label={t('change.open', { name })}
      onClick={onOpen}
    >
      {src ? <img src={src} alt="" class="size-full object-cover" /> : <Icon name={ICONS[kind]} class="size-5 text-muted" />}
    </button>
  );
}

/**
 * One line of what changed (none once the version after is gone: the card says so), and what it opens on when there is
 * something to compare: a text's lines, an image before and after
 */
function useWhat(c: FileChange, kind: Kind, before: Version | undefined, after: Version | undefined, contents: { before?: string | Blob; after?: string | Blob } | undefined): { line?: string; detail?: ComponentChildren } {
  const texts = typeof contents?.after === 'string' && (c.before === undefined || typeof contents.before === 'string') ? { before: typeof contents.before === 'string' ? contents.before : '', after: contents.after } : undefined;
  const compared = texts && texts.before.length + texts.after.length <= COMPARED_CHARS ? texts : undefined;
  const [was, is] = [compared?.before, compared?.after];
  const counts = useMemo(() => {
    if (was === undefined || is === undefined) return undefined;
    const lines = lineDiff(was, is);
    return { added: lines.filter((l) => l.type === 'add').length, removed: lines.filter((l) => l.type === 'del').length };
  }, [was, is]);
  if (!after) return {};
  if (c.before === undefined) return { line: t('change.made', { size: formatBytes(after.bytes) }) };
  if (!before) return { line: t('change.beforeGone') };
  if (counts && compared && (kind === 'text' || kind === 'page'))
    return { line: t('change.lines', { added: formatNumber(counts.added), removed: formatNumber(counts.removed) }), detail: <Diff before={compared.before} after={compared.after} /> };
  const line = t('change.size', { before: formatBytes(before.bytes), after: formatBytes(after.bytes) });
  if (kind === 'image' && contents?.before instanceof Blob && contents.after instanceof Blob)
    return {
      line,
      detail: (
        <div class="grid max-w-lg grid-cols-2 gap-2">
          <Shot label={t('change.before')} blob={contents.before} />
          <Shot label={t('change.after')} blob={contents.after} />
        </div>
      )
    };
  return { line };
}

function Shot({ label, blob }: { label: string; blob: Blob }) {
  const url = useUrl(blob);
  return (
    <figure class="min-w-0">
      <div class="aspect-[4/3] overflow-hidden rounded-lg border border-line bg-glass-strong">{url && <img src={url} alt={label} class="size-full object-contain" />}</div>
      <figcaption class="mt-0.5 text-xs text-muted">{label}</figcaption>
    </figure>
  );
}

type Point = { fileId: string; at: number; name: string; mime: string };

/** Whether an answer that wrote the file goes on: it may write it again */
const isWaiting = (fileId: string) => writersOf(fileId).length > 0;

/** Going back, in the chat: why it waits stands beside it (a view of the file says so itself) */
function CardRestore({ class: className, ...p }: Point & { class?: string }) {
  return (
    <span class={cx('flex flex-wrap items-center gap-x-3 gap-y-1', className)}>
      <Restore {...p} />
      {isWaiting(p.fileId) && <span class="fade-in text-xs text-muted">{t('change.waits')}</span>}
    </span>
  );
}

/**
 * Make that version the file's current one again: a new version, so this too can be gone back from. It waits for an
 * answer at work on the file, which would go on from what it wrote
 */
export function Restore({ fileId, at, name, mime }: Point) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const content = await readVersion(fileId, at);
      if (content === undefined) throw new Error(t('change.gone'));
      await setContent(fileId, content, mime, 'user');
    } catch (e) {
      showToast(t('change.restoreFailed', { message: messageOf(e) }), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button variant="outline" class="px-2.5 py-1 text-xs" aria-label={t('change.restoreName', { name })} disabled={busy || isWaiting(fileId)} onClick={() => void run()}>
      {busy ? <Spinner /> : <Icon name="history" class="size-3.5" />}
      {t('change.restore')}
    </Button>
  );
}
