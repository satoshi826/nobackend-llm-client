// A stored file in the preview (components/preview), shown as what it holds: a text, an image or a video, a PDF, or a
// file the app only keeps. In the preview's bar: its name (renamed in place), where it is, and what can be done with it
import { useEffect } from 'preact/hooks';
import { MediaViewer } from '../../../components/media/Viewer';
import { Later } from '../../../components/ui';
import { fileList, refreshFiles } from '../state';
import { FileName, FilePlace, UseInChat } from './common';
import { FileView } from './FileView';
import { OtherFile } from './OtherFile';
import { FilePreviewPlaceholder } from './placeholders';
import { t } from '../messages';

export function FilePreview({ id }: { id: string }) {
  useEffect(() => {
    if (!fileList.peek()) void refreshFiles();
  }, []);
  const files = fileList.value;
  if (!files)
    return (
      <Later>
        <FilePreviewPlaceholder id={id} />
      </Later>
    );
  const f = files.find((x) => x.id === id);
  if (!f) return <p class="grid flex-1 place-items-center px-4 text-sm text-muted">{t('file.notFound')}</p>;
  if (f.kind === 'text') return <FileView f={f} />;
  if (f.kind === 'image' || f.kind === 'video')
    return <MediaViewer item={{ fileId: f.id, conversationId: f.conversationId, messageId: f.messageId }} video={f.kind === 'video'} title={<FileName f={f} />} place={<FilePlace f={f} />} use={<UseInChat files={[f]} />} />;
  return <OtherFile f={f} />;
}
