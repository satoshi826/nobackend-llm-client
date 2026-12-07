// A file on its own page (#/f/<id>), shown as what it holds: a text, an image or a video, or a file the app only keeps
import { useEffect } from 'preact/hooks';
import { Button, Icon, Later } from '../../../components/ui';
import { closeFileView, fileList, refreshFiles } from '../state';
import { FilePagePlaceholder } from './placeholders';
import { FileView } from './FileView';
import { ImagePage } from './ImagePage';
import { OtherFile } from './OtherFile';
import { t } from '../messages';

export function FilePage({ id = '' }: { id?: string }) {
  useEffect(() => {
    if (!fileList.peek()) void refreshFiles();
  }, []);
  const files = fileList.value;
  if (!files)
    return (
      <Later>
        <FilePagePlaceholder />
      </Later>
    );
  const f = files.find((x) => x.id === id);
  if (!f)
    return (
      <main class="grid flex-1 place-items-center text-sm text-muted">
        <div class="text-center">
          <p>{t('file.notFound')}</p>
          <Button class="mt-3" variant="outline" onClick={closeFileView}>
            <Icon name="chevron-left" />
            {t('file.back')}
          </Button>
        </div>
      </main>
    );
  if (f.kind === 'text') return <FileView f={f} />;
  if (f.kind === 'image' || f.kind === 'video') return <ImagePage f={f} />;
  return <OtherFile f={f} />;
}
