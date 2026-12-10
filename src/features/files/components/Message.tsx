// Files inside the chat: the card under a file tool call, and the files attached to a user message
import { useEffect, useState } from 'preact/hooks';
import type { MessageRecord } from '../../../lib/db/schema';
import type { FileEntry } from '../../../lib/db/catalog';
import { getFile } from '../../../lib/db/files';
import type { Part } from '../../../lib/providers/types';
import { Icon } from '../../../components/ui';
import { MediaThumb } from '../../../components/media/Thumb';
import { openPreview } from '../../../state/preview';
import { filesVersion } from '../../../state/stored';
import { parseFileToolDetails, PREVIEW_PAGE } from '../tools';
import { INSPECT_VIEWS } from '../../../lib/sandbox/client';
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
  if (!d || !id || p.name === 'read_file') return null;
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
          onClick={() => openPreview([{ fileId: id }])}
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
 * The screenshot preview_page showed the model, in the shape of the view it was taken in; it opens in the preview. It
 * holds its own data: no file, so the preview only shows it
 */
function PageShot({ p, name }: { p: ToolPart; name: string }) {
  const shot = p.name === PREVIEW_PAGE ? p.modelMedia?.find((m) => m.fileId === undefined && m.data) : undefined;
  if (!shot) return null;
  const { width, height } = INSPECT_VIEWS[fieldsOf(p.input).viewport === 'phone' ? 'phone' : 'desktop'];
  const src = `data:${shot.mimeType};base64,${shot.data}`;
  const alt = t('msg.screenshot', { name });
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

export function UserAttachments({ m }: { m: MessageRecord }) {
  if (!m.attachments?.length) return null;
  return (
    <div class="mb-1 flex flex-wrap justify-end gap-1">
      {m.attachments.map((a) => (a.mime.startsWith('image/') ? <AttachedImage key={a.fileId} a={a} /> : <AttachmentChip key={a.fileId} a={a} />))}
    </div>
  );
}

/** An image sent with a message, as a thumbnail that opens it; a chip once it is deleted */
function AttachedImage({ a }: { a: NonNullable<MessageRecord['attachments']>[number] }) {
  const file = useFile(a.fileId);
  if (!file) return <AttachmentChip a={a} />;
  return <MediaThumb fileId={a.fileId} alt={a.name} class="size-16 border border-line" onOpen={() => openPreview([{ fileId: a.fileId }])} />;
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
      <span class="tabular-nums opacity-70">{file ? formatBytes(file.bytes) : exists ? '' : t('msg.fileDeleted')}</span>
    </>
  );
  if (!exists) return <span class="inline-flex max-w-full items-center gap-1 rounded-full border border-line px-2 py-0.5 text-xs text-muted" data-tip={title}>{inner}</span>;
  return (
    <button
      type="button"
      class="inline-flex max-w-full items-center gap-1 rounded-full border border-line bg-glass px-2 py-0.5 text-xs text-ink hover:border-line-strong hover:bg-glass-strong"
      data-tip={title}
      onClick={() => openPreview([{ fileId: a.fileId }])}
    >
      {inner}
    </button>
  );
}
