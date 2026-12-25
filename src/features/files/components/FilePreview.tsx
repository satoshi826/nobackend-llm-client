// A stored file in the preview (components/preview), shown as what it holds: a text, an image or a video, a 3D model, a
// PDF, or a file the app only keeps. In the preview's bar: its name (renamed in place), where it is, and what can be done with it
import { useContext, useMemo } from 'preact/hooks';
import { computed } from '@preact/signals';
import { MediaViewer } from '../../../components/media/Viewer';
import { Later } from '../../../components/ui';
import { tooLargeToOpen } from '../../../lib/db/files';
import { fileEntry } from '../state';
import { FileName, FilePlace, UseInChat } from './common';
import { FileView } from './FileView';
import { OtherFile } from './OtherFile';
import { editable, ModelFile } from './ModelFile';
import { InPane } from '../../../components/preview/Preview';
import { lazyComponent } from '../../../components/lazy';
import { pane } from '../../../state/screen/ui';
import { isModel } from '../../../lib/sandbox/view-3d-options';
import { FilePreviewPlaceholder } from './placeholders';
import { t } from '../messages';

/** The scene editor, loaded when a model is first edited (it is large, and only some edit) */
const SceneEdit = lazyComponent(() => import('./SceneEdit.on-use').then((m) => m.SceneEdit), { placeholder: ({ f }) => <FilePreviewPlaceholder id={f.id} /> });

export function FilePreview({ id }: { id: string }) {
  // Drawn again only when this file changes, not with every change to the others
  const f = useMemo(() => computed(() => fileEntry(id)), [id]).value;
  // A model in the pane beside the chat may be edited there
  const inPane = useContext(InPane);
  const editing = !!pane.value?.editing;
  if (f === undefined)
    return (
      <Later>
        <FilePreviewPlaceholder id={id} />
      </Later>
    );
  if (!f) return <p class="grid flex-1 place-items-center px-4 text-sm text-muted">{t('file.notFound')}</p>;
  // The app never reads it: its card says so
  if (tooLargeToOpen(f)) return <OtherFile f={f} />;
  if (isModel(f.path)) return inPane && editing && editable(f) ? <SceneEdit f={f} /> : <ModelFile key={f.id} f={f} />;
  if (f.kind === 'text') return <FileView f={f} />;
  if (f.kind === 'image' || f.kind === 'video')
    return <MediaViewer item={{ fileId: f.id, conversationId: f.conversationId, messageId: f.messageId }} video={f.kind === 'video'} title={<FileName f={f} />} place={<FilePlace f={f} />} use={<UseInChat files={[f]} />} />;
  return <OtherFile f={f} />;
}
