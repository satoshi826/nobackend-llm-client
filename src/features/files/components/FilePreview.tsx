// A stored file in the preview (components/preview), shown as what it holds: a text, an image or a video, a 3D model, a
// PDF, or a file the app only keeps. In the preview's bar: its name (renamed in place), where it is, and what can be done with it
import { useMemo } from 'preact/hooks';
import { computed } from '@preact/signals';
import { MediaViewer } from '../../../components/media/Viewer';
import { Later } from '../../../components/ui';
import { fileEntry } from '../state';
import { FileName, FilePlace, UseInChat } from './common';
import { FileView } from './FileView';
import { OtherFile } from './OtherFile';
import { ModelFile } from './ModelFile';
import { isModel } from '../../../lib/sandbox/view-3d-options';
import { FilePreviewPlaceholder } from './placeholders';
import { t } from '../messages';

export function FilePreview({ id }: { id: string }) {
  // Drawn again only when this file changes, not with every change to the others
  const f = useMemo(() => computed(() => fileEntry(id)), [id]).value;
  if (f === undefined)
    return (
      <Later>
        <FilePreviewPlaceholder id={id} />
      </Later>
    );
  if (!f) return <p class="grid flex-1 place-items-center px-4 text-sm text-muted">{t('file.notFound')}</p>;
  if (isModel(f.path)) return <ModelFile f={f} />;
  if (f.kind === 'text') return <FileView f={f} />;
  if (f.kind === 'image' || f.kind === 'video')
    return <MediaViewer item={{ fileId: f.id, conversationId: f.conversationId, messageId: f.messageId }} video={f.kind === 'video'} title={<FileName f={f} />} place={<FilePlace f={f} />} use={<UseInChat files={[f]} />} />;
  return <OtherFile f={f} />;
}
