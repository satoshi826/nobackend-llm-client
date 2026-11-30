// A file that is neither text nor a picture, on its own page: a PDF's pages (or its text), or what any other is (an
// archive, a document of another app), where it came from, and what can be done with it; a sound plays
import { baseName, folderOf } from '../../../lib/paths';
import type { FileEntry } from '../../../lib/db/catalog';
import { formatBytes, formatDateTime } from '../../../lib/i18n';
import { Button, Icon, IconButton } from '../../../components/ui';
import { showChat } from '../../../state/conversations';
import { useBlobUrl } from '../../../components/media/urls';
import { attachExisting, closeFileView, downloadFile, fileReturnsToChat, openFolder } from '../state';
import { KIND_ICONS } from '../filer/use-items';
import { DeleteFileButton, FileName, FolderCrumbs, SubBar, WebSource } from './common';
import { FilesHeader } from './FilesHeader';
import { PdfBody } from './PdfView';
import { t } from '../messages';

export function OtherFile({ f }: { f: FileEntry }) {
  const folder = folderOf(f.path);
  const audio = f.mime.startsWith('audio/');
  const url = useBlobUrl(audio ? f.id : undefined);
  const from = f.origin.kind === 'made' ? t('view.document') : f.origin.kind === 'upload' ? t('view.upload') : t('other.fromWeb');
  return (
    <main class="flex min-w-0 flex-1 flex-col">
      <FilesHeader
        title={
          <div class="flex min-w-0 flex-1 items-center px-1">
            <FolderCrumbs folder={folder} name={baseName(f.path)} />
          </div>
        }
        searchIn={folder}
        onSearch={() => openFolder(folder || null)}
      />
      <SubBar
        start={
          <>
            <Button
              class="text-sm"
              aria-label={t('useInChat')}
              title={t('useInChatTitle')}
              onClick={() => {
                void attachExisting(f.id);
                showChat();
              }}
            >
              <Icon name="paperclip" />
              <span class="hidden sm:inline">{t('useInChat')}</span>
            </Button>
            <IconButton label={t('download')} onClick={() => void downloadFile(f)}>
              <Icon name="download" />
            </IconButton>
            <DeleteFileButton f={f} />
          </>
        }
        center={<FileName f={f} />}
        end={
          // Back to where it was opened from: the chat, or the Files tab
          <IconButton label={fileReturnsToChat() ? t('file.backToChat') : t('file.close')} onClick={closeFileView}>
            <Icon name="x" class="size-5" />
          </IconButton>
        }
      />
      <WebSource f={f} />
      <div class="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 sm:px-3 md:pl-0 md:pr-3">
        {f.kind === 'pdf' ? (
          <div class="glass rise mx-auto my-3 w-full max-w-3xl rounded-[22px] px-3 py-4 sm:my-4 sm:px-5">
            <PdfBody f={f} />
          </div>
        ) : (
          <div class="glass rise mx-auto my-3 w-full max-w-xl rounded-[22px] px-5 py-6 sm:my-4 sm:px-8">
            <div class="flex items-center gap-3">
              <Icon name={KIND_ICONS[f.kind]} class="size-10 shrink-0 text-muted" />
              <p class="min-w-0 text-sm text-muted [overflow-wrap:anywhere]">{t('other.cannotOpen')}</p>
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
        )}
      </div>
    </main>
  );
}
