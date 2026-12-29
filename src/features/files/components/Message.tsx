// Files inside the chat: the card under a file tool call, the files an answer changed and those its text links to, and
// the files attached to a user message
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { MessageRecord } from '../../../lib/db/schema';
import type { FileEntry } from '../../../lib/db/catalog';
import { getFile } from '../../../lib/db/files';
import type { Part } from '../../../lib/providers/types';
import { Bone, Chevron, Icon } from '../../../components/ui';
import type { FileLinkProps } from '../../../components/extensions';
import { lazyComponent } from '../../../components/lazy';
import { answerChanges } from '../changes';
import { MediaThumb } from '../../../components/media/Thumb';
import { openPreview } from '../../../state/screen/preview';
import { openBeside } from '../../../components/preview/unsaved';
import { filesVersion } from '../../../state/stored';
import { parseFileToolDetails, PREVIEW_3D, PREVIEW_PAGE, type FileChange } from '../tools';
import { INSPECT_VIEWS } from '../../../lib/sandbox/client';
import { pointedName } from '../state/pointed';
import { SitesQuestion } from './Sites';
import { formatBytes } from '../../../lib/i18n';
import { formatNumber } from '../../../lib/i18n';
import { t } from '../messages';
import { fieldsOf } from '../../../lib/parse';

type ToolPart = Extract<Part, { type: 'tool' }>;

/** A file as it is now in the Files tab (looked up again after any change): null once deleted, undefined until known */
function useFile(id: string): FileEntry | null | undefined {
  const [file, setFile] = useState<FileEntry | null | undefined>(undefined);
  const v = filesVersion.value;
  useEffect(() => {
    let alive = true;
    void getFile(id).then((f) => alive && setFile(f ?? null), () => {});
    return () => {
      alive = false;
    };
  }, [id, v]);
  return file;
}

/** Under a file tool's card: the file it made or tried, and for a tried page, the sites it asked for that are not allowed */
export function FileToolDetail({ p, live }: { p: ToolPart; live: boolean }) {
  return (
    <>
      <FileCard p={p} />
      {p.name === PREVIEW_PAGE && <SitesQuestion p={p} live={live} />}
    </>
  );
}

function FileCard({ p }: { p: ToolPart }) {
  const d = parseFileToolDetails(p.uiDetails);
  const id = d?.fileId;
  const file = useFile(id ?? '');
  // A file the call made or changed shows in the answer's list of changes (AnswerChanges)
  if (!d || !id || p.name === 'read_file' || d.change) return null;
  return (
    <div class="border-t border-line px-3 py-2">
      {file === null ? (
        <div class="flex items-center gap-2 text-sm text-muted">
          <Icon name="file" class="size-5 shrink-0" />
          <span class="min-w-0 flex-1 truncate">{d.name}</span>
          <span class="shrink-0 text-xs">{t('msg.fileDeleted')}</span>
        </div>
      ) : (
        <button
          type="button"
          class="flex w-full items-center gap-2 rounded-lg border border-line bg-glass px-3 py-2 text-left hover:bg-glass-strong"
          onClick={() => void openBeside(id)}
        >
          <Icon name="file" class="size-5 shrink-0 text-accent-text" />
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm font-medium text-ink-strong">{d.name}</span>
            {file && <span class="block text-xs text-muted">{formatBytes(file.bytes)}</span>}
          </span>
          <span class="shrink-0 text-xs text-accent-text">{t('open')}</span>
        </button>
      )}
      <PageShot p={p} name={d.name} />
    </div>
  );
}

/**
 * The picture preview_page or preview_3d showed the model, in its shape (the view a screenshot was taken in, the grid
 * of a model's views); it opens in the preview. It holds its own data: no file, so the preview only shows it
 */
function PageShot({ p, name }: { p: ToolPart; name: string }) {
  const shot = p.name === PREVIEW_PAGE || p.name === PREVIEW_3D ? p.modelMedia?.find((m) => m.fileId === undefined && m.data) : undefined;
  if (!shot) return null;
  const { width, height } = p.name === PREVIEW_3D ? viewsGrid(fieldsOf(p.input).views) : INSPECT_VIEWS[fieldsOf(p.input).viewport === 'phone' ? 'phone' : 'desktop'];
  const src = `data:${shot.mimeType};base64,${shot.data}`;
  const alt = t(p.name === PREVIEW_3D ? 'msg.views3d' : 'msg.screenshot', { name });
  return (
    <MediaThumb
      src={src}
      alt={alt}
      full
      class="mt-2 block border border-line"
      style={{ aspectRatio: `${width} / ${height}`, width: `min(100%, 20rem, ${((15 * width) / height).toFixed(3)}rem)` }}
      onOpen={() => openPreview([{ src, name: alt }])}
    />
  );
}

/** The grid preview_3d draws a model's views in, as the view does (sandbox/view-3d.js): its columns and rows */
function viewsGrid(views: unknown): { width: number; height: number } {
  const n = Array.isArray(views) && views.length ? views.length : 4;
  const width = n <= 1 ? 1 : n <= 4 ? 2 : 3;
  return { width, height: Math.ceil(n / width) };
}

const ChangeList = lazyComponent(() => import('./Changes').then((m) => m.ChangeList), { placeholder: ChangeListPlaceholder });

function ChangeListPlaceholder({ changes }: { changes: FileChange[] }) {
  return (
    <div class="divide-y divide-line">
      {changes.map((c) => (
        <div key={c.fileId} class="px-3 py-1.5">
          <Bone class="h-7 w-2/3 rounded-md" />
        </div>
      ))}
    </div>
  );
}

function FileShownPlaceholder() {
  return <Bone class="h-[84px] rounded-xl" />;
}

/** Under an answer: one line saying how many files it made or changed, which opens on the list of them */
/** The files the answer changed: a button in the line under it, opening their list below that line */
export function ChangesButton({ m, open, onToggle }: { m: MessageRecord; open: boolean; onToggle(): void }) {
  const parts = m.parts;
  const n = useMemo(() => answerChanges(parts).length, [parts]);
  if (!n) return null;
  return (
    <button type="button" class="ml-1 inline-flex h-8 min-w-0 items-center gap-1.5 rounded-[10px] px-2 hover:bg-glass hover:text-ink" aria-expanded={open} onClick={onToggle}>
      <Icon name="history" class="size-3.5 shrink-0" />
      <span class="truncate">{t('change.count', { n: formatNumber(n) })}</span>
      <Chevron open={open} />
    </button>
  );
}

export function AnswerChanges({ m }: { m: MessageRecord }) {
  const parts = m.parts;
  const changes = useMemo(() => answerChanges(parts), [parts]);
  return (
    <div class="mt-1 rounded-lg border border-line text-xs">
      <ChangeList changes={changes} />
    </div>
  );
}

/** A link in an answer's text to a file (FileLink, loaded with the list of changes); until then its text, or a card's place */
export const FileLink = lazyComponent(() => import('./Changes').then((m) => m.FileLink), {
  placeholder: ({ label, alone }: FileLinkProps) => (alone ? <FileShownPlaceholder /> : <>{label}</>)
});

export function UserAttachments({ m }: { m: MessageRecord }) {
  const { attachments = [], pointed } = m;
  if (!attachments.length && !pointed) return null;
  return (
    <div class="mb-1 flex flex-wrap justify-end gap-1">
      {pointed && <PointedChip p={pointed} />}
      {attachments.map((a) => (a.mime.startsWith('image/') ? <AttachedImage key={a.fileId} a={a} /> : <AttachmentChip key={a.fileId} a={a} />))}
    </div>
  );
}

/** What a message pointed at in a scene; it opens the scene */
function PointedChip({ p }: { p: NonNullable<MessageRecord['pointed']> }) {
  const file = useFile(p.fileId);
  const inner = (
    <>
      <Icon name="chat" class="size-3 shrink-0" />
      <span class="truncate">{t('pointed.this', { name: pointedName(p.objects) })}</span>
    </>
  );
  const look = 'inline-flex max-w-full items-center gap-1 rounded-full border border-line px-2 py-0.5 text-xs';
  if (file === null) return <span class={`${look} text-muted`}>{inner}</span>;
  return (
    <button type="button" class={`${look} bg-glass text-ink hover:border-line-strong hover:bg-glass-strong`} data-tip={p.name} onClick={() => void openBeside(p.fileId)}>
      {inner}
    </button>
  );
}

/** An image sent with a message, as a thumbnail that opens it; a chip once it is deleted */
function AttachedImage({ a }: { a: NonNullable<MessageRecord['attachments']>[number] }) {
  const file = useFile(a.fileId);
  if (!file) return <AttachmentChip a={a} />;
  return <MediaThumb fileId={a.fileId} alt={a.name} class="size-16 border border-line" onOpen={() => void openBeside(a.fileId)} />;
}

/** A file sent with a message: opens it, or says it was deleted (what was sent stays in the message) */
function AttachmentChip({ a }: { a: NonNullable<MessageRecord['attachments']>[number] }) {
  const file = useFile(a.fileId);
  const exists = file !== null;
  const title = 'text' in a && a.text.length < a.totalChars ? t('msg.partial', { sent: formatNumber(a.text.length), total: formatNumber(a.totalChars) }) : t('msg.sent');
  const inner = (
    <>
      <Icon name="paperclip" class="size-3" />
      <span class="truncate">{a.name}</span>
      <span class="tabular-nums text-muted">{file ? formatBytes(file.bytes) : exists ? '' : t('msg.fileDeleted')}</span>
    </>
  );
  if (!exists) return <span class="inline-flex max-w-full items-center gap-1 rounded-full border border-line px-2 py-0.5 text-xs text-muted" data-tip={title}>{inner}</span>;
  return (
    <button
      type="button"
      class="inline-flex max-w-full items-center gap-1 rounded-full border border-line bg-glass px-2 py-0.5 text-xs text-ink hover:border-line-strong hover:bg-glass-strong"
      data-tip={title}
      onClick={() => void openBeside(a.fileId)}
    >
      {inner}
    </button>
  );
}
