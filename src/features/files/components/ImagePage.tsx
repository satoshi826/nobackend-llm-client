// An image or a video on its own page in the Files tab: the same header as its folder, then the viewer every image
// opens in (components/media), with the chat it was made in beside its name, stepping through the images listed with it
import { folderOf } from '../../../lib/paths';
import type { FileEntry } from '../../../lib/db/catalog';
import { MediaViewer } from '../../../components/media/Viewer';
import type { MediaItem } from '../../../state/media';
import { closeFileView, fileReturnsToChat, imagesToStep, openFolder, openImage } from '../state';
import { FolderCrumbs, SourceChat } from './common';
import { FilesHeader } from './FilesHeader';
import { t } from '../messages';

export function ImagePage({ f }: { f: FileEntry }) {
  const id = f.id;
  const siblings = imagesToStep(id);
  const at = Math.max(0, siblings.indexOf(id));
  const folder = folderOf(f.path);
  const item: MediaItem = { fileId: id, conversationId: f.conversationId, messageId: f.messageId, name: f.path, video: f.kind === 'video' };
  return (
    <main class="flex min-w-0 flex-1 flex-col">
      <FilesHeader
        title={
          <div class="flex min-w-0 flex-1 items-center px-1">
            <FolderCrumbs folder={folder} />
          </div>
        }
        searchIn={folder}
        onSearch={() => openFolder(folder || null)}
      />
      <div class="flex min-h-0 flex-1 flex-col pt-1 md:pr-3">
        <MediaViewer
          item={item}
          at={{ index: at, total: Math.max(1, siblings.length) }}
          step={(d) => siblings.length > 1 && openImage(siblings[(at + d + siblings.length) % siblings.length], siblings)}
          // Back to where it was opened from: the chat, or the Files tab
          close={closeFileView}
          closeLabel={fileReturnsToChat() ? t('file.backToChat') : t('file.close')}
          deleted={() => {
            const rest = siblings.filter((s) => s !== id);
            if (rest.length) openImage(rest[Math.min(at, rest.length - 1)], rest);
            else closeFileView();
          }}
          aside={<SourceChat conversationId={f.conversationId} />}
        />
      </div>
    </main>
  );
}
