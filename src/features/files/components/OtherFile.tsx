// A file that is neither text nor a picture, in the preview: a PDF's pages (or its text), or what any other is (an
// archive, a document of another app), where it came from, and what can be done with it; a sound plays. A file of any
// kind too large to open is told as one: it is used and deleted in its folder
import type { FileEntry } from '../../../lib/db/catalog';
import { tooLargeToOpen } from '../../../lib/db/files';
import { formatBytes, formatDateTime } from '../../../lib/i18n';
import { Icon, IconButton } from '../../../components/ui';
import { useBlobUrl } from '../../../components/media/urls';
import { PreviewBar } from '../../../components/preview/Preview';
import { downloadFile } from '../state';
import { KIND_ICONS } from '../filer/use-items';
import { DeleteFileButton, FileName, FilePlace, UseInChat, WebSource } from './common';
import { PdfBody } from './PdfView';
import { t } from '../messages';

export function OtherFile({ f }: { f: FileEntry }) {
  const large = tooLargeToOpen(f);
  const audio = f.mime.startsWith('audio/') && !large;
  const url = useBlobUrl(audio ? f.id : undefined);
  const from = f.origin.kind === 'made' ? t('view.document') : f.origin.kind === 'upload' ? t('view.upload') : t('other.fromWeb');
  return (
    <>
      <PreviewBar
        title={<FileName f={f} />}
        place={<FilePlace f={f} />}
        actions={
          !large && (
            <>
              <UseInChat files={[f]} />
              <IconButton label={t('download')} onClick={() => void downloadFile(f)}>
                <Icon name="download" />
              </IconButton>
              <DeleteFileButton f={f} />
            </>
          )
        }
      />
      <WebSource f={f} />
      {f.kind === 'pdf' && !large ? (
        <PdfBody f={f} />
      ) : (
        <div tabIndex={0} class="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 focus-visible:-outline-offset-2 sm:px-3">
          <div class="glass rise mx-auto my-3 w-full max-w-xl rounded-[22px] px-5 py-6 sm:my-4 sm:px-8">
            <div class="flex items-center gap-3">
              <Icon name={KIND_ICONS[f.kind]} class="size-10 shrink-0 text-muted" />
              <p class="min-w-0 text-sm text-muted [overflow-wrap:anywhere]">{t(large ? 'other.tooLarge' : 'other.cannotOpen')}</p>
            </div>
            {audio && url && <audio controls src={url} class="mt-4 w-full" />}
            <dl class="mt-5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
              <dt class="text-muted">{t('other.type')}</dt>
              <dd class="[overflow-wrap:anywhere]">{f.mime}</dd>
              <dt class="text-muted">{t('other.size')}</dt>
              <dd class="tabular-nums">{formatBytes(f.bytes)}</dd>
              <dt class="text-muted">{t('other.saved')}</dt>
              <dd class="tabular-nums">{formatDateTime(f.updatedAt)}</dd>
              <dt class="text-muted">{t('other.from')}</dt>
              <dd>{from}</dd>
            </dl>
          </div>
        </div>
      )}
    </>
  );
}
