// A file in the preview or the pane, under the videos the user is making of it when it is a scene: how each goes, and how it
// ended until they put it away, whether the file is looked at or edited
import type { ComponentType } from 'preact';
import { TaskCard, taskState } from '../../../components/chat/TaskCard';
import { Button, Icon } from '../../../components/ui';
import { catalogFile } from '../../../lib/db/catalog';
import type { TaskRecord } from '../../../lib/db/schema';
import { baseName } from '../../../lib/paths';
import { openPreview } from '../../../state/screen/preview';
import { filesVersion } from '../../../state/stored';
import { putAway, tasksFrom } from '../../../state/tasks';
import { t } from '../messages';

export const withSceneVideos = (File: ComponentType<{ id: string }>) =>
  function FileAndVideos({ id }: { id: string }) {
    return (
      <>
        {tasksFrom(id).map((x) => (
          <TaskCard key={x.id} card={x}>
            <VideoEnd x={x} />
          </TaskCard>
        ))}
        <File id={id} />
      </>
    );
  };

function VideoEnd({ x }: { x: TaskRecord }) {
  // Looked up again after any change of the files
  void filesVersion.value;
  const { how } = taskState(x);
  if (!how) return null;
  const video = how === 'done' ? catalogFile(x.fileId) : undefined;
  const error = x.from?.ended?.error?.message;
  return (
    <>
      {how === 'failed' && <p>{t('render.failedHere')}</p>}
      {how === 'lost' && <p>{t('render.lostHere')}</p>}
      {error && <p class="break-words text-danger">{error}</p>}
      {video && x.render?.rasterized !== undefined && <p>{t('render.rasterized')}</p>}
      <div class="flex flex-wrap gap-2">
        {video && (
          <Button variant="outline" class="min-w-0 text-xs pointer-coarse:h-10" onClick={() => openPreview([{ fileId: video.id }])}>
            <Icon name="play" class="size-3.5" />
            <span class="truncate">{t('render.open', { name: baseName(video.path) })}</span>
          </Button>
        )}
        <Button class="text-xs pointer-coarse:h-10" onClick={() => void putAway(x.id)}>
          {t('render.putAway')}
        </Button>
      </div>
    </>
  );
}
