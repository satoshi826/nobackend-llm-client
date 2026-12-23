// An image or a video in the preview, whoever opened it. In the preview's bar: download, copy its prompt and delete.
// Below: the item, which a swipe steps from; then its prompt, and what features make from it. An image a message holds
// itself (no file) is only shown, with its name and download.
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { removeFiles, type MediaItem } from '../../state/media';
import { downloadStored, openChatOf, promptOf } from '../../state/screen/media';
import { closePreview, preview, stepPreview, type HeldImage } from '../../state/screen/preview';
import { isStreaming } from '../../state/screen/open';
import { showToast } from '../../state/toast';
import { askConfirm } from '../ConfirmDialog';
import { copyText } from '../clipboard';
import { mediaActions, textOf, type MediaAction } from '../extensions';
import { PreviewBar } from '../preview/Preview';
import { Button, Icon, IconButton, Later, Placeholder, TextField, cx, useSwipeStep } from '../ui';
import { PicturePlaceholder } from '../placeholders';
import { releaseMediaUrls, useBlobUrl, useImageUrl } from './urls';
import { t } from './messages';
import { isTemporary } from '../../lib/db/catalog';
import { TRASH_DAYS } from '../../lib/db/trash';
import { formatNumber } from '../../lib/i18n';

/** Ask, then delete images and videos (the preview, the file manager) */
export async function confirmDeleteMedia(ids: string[]): Promise<boolean> {
  const ok = await askConfirm({
    title: ids.length > 1 ? t('delete.titleMany', { n: ids.length }) : t('delete.titleOne'),
    // A temporary chat's are gone at once; the others go into the trash
    message: ids.some((id) => !isTemporary(id)) ? t('delete.toTrash', { days: formatNumber(TRASH_DAYS) }) : t('delete.message'),
    confirmLabel: t('delete.confirm'),
    danger: true
  });
  if (!ok) return false;
  await removeFiles(ids);
  releaseMediaUrls(ids);
  showToast(ids.length > 1 ? t('delete.doneMany', { n: ids.length }) : t('delete.doneOne'));
  return true;
}

/**
 * title: its name in the bar; place: where it is (a stored file's folder and chat); use: what else can be done with it,
 * before its own actions. The preview draws each item afresh, so what was being done with one (an instruction typed)
 * does not carry over to the next
 */
export function MediaViewer({ item, video, title, place, use }: { item: MediaItem | HeldImage; video?: boolean; title: ComponentChildren; place?: ComponentChildren; use?: ComponentChildren }) {
  const stored = 'fileId' in item ? item : undefined;
  const held = 'fileId' in item ? undefined : item;
  const imageUrl = useImageUrl(stored && !video ? stored.fileId : undefined);
  const videoUrl = useBlobUrl(stored && video ? stored.fileId : undefined);
  const url = held ? held.src : video ? videoUrl : imageUrl;
  const [asking, setAsking] = useState<MediaAction | null>(null);
  const [text, setText] = useState('');
  const swipe = useSwipeStep((preview.value?.items.length ?? 0) > 1 ? stepPreview : undefined);

  const prompt = stored ? promptOf(stored) : '';
  // Made from an image whose bytes are here; each runs in the image's chat
  const actions = stored && !video && url ? mediaActions.flatMap((a) => {
        const offer = a.offer(stored);
        return offer ? [{ a, title: offer.title }] : [];
      }) : [];
  const busy = isStreaming.value;
  const run = async (a: MediaAction, input?: string) => {
    if (!stored) return;
    closePreview();
    await openChatOf(stored);
    await a.run(stored, input);
  };
  const download = () => {
    if (stored) void downloadStored(stored.fileId);
    else if (url) {
      const link = document.createElement('a');
      link.href = url;
      link.download = `screenshot.${/^data:image\/(\w+)/.exec(url)?.[1] ?? 'png'}`;
      link.click();
    }
  };

  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <PreviewBar
        title={title}
        place={place}
        actions={
          <>
            {use}
            {url && (
              <IconButton label={t('viewer.download')} onClick={download}>
                <Icon name="download" />
              </IconButton>
            )}
            {prompt && (
              <IconButton label={t('viewer.copyPrompt')} onClick={() => void copyText(prompt, t('viewer.copied'))}>
                <Icon name="copy" />
              </IconButton>
            )}
            {stored && (
              // Deleted, it leaves the preview, which shows the next item
              <IconButton variant="remove" label={t(video ? 'viewer.deleteVideo' : 'viewer.delete')} onClick={() => void confirmDeleteMedia([stored.fileId])}>
                <Icon name="trash" />
              </IconButton>
            )}
          </>
        }
      />
      <div {...swipe} class={cx('relative flex min-h-0 flex-1 items-center justify-center p-2 text-muted', swipe.class)}>
        {url === null ? (
          <p class="text-sm">{t('thumb.failed')}</p>
        ) : !url ? (
          <Later>
            <Placeholder>
              <PicturePlaceholder />
            </Placeholder>
          </Later>
        ) : video ? (
          <video key={url} src={url} controls autoPlay playsInline class="max-h-full max-w-full" />
        ) : (
          <img src={url} alt={held?.name ?? (prompt || t('viewer.alt'))} class="max-h-full max-w-full object-contain" />
        )}
      </div>
      {(prompt || actions.length > 0) && (
        <div class="mx-auto w-full max-w-3xl space-y-2 px-3 pt-1 pb-3">
          {prompt && <p class="line-clamp-3 text-center text-xs leading-5 break-words text-muted">{prompt}</p>}
          {actions.length > 0 && (
            <div class="flex flex-wrap items-center justify-center gap-1" role="group" aria-label={t('viewer.make')}>
              {actions.map(({ a, title }) => (
                <Button
                  key={a.id}
                  variant="outline"
                  class={cx('px-2.5! py-1.5! text-xs', asking === a && 'border-line-strong! bg-glass-strong!')}
                  title={title}
                  disabled={busy}
                  aria-pressed={a.instruction ? asking === a : undefined}
                  onClick={() => (a.instruction ? setAsking(asking === a ? null : a) : void run(a))}
                >
                  <Icon name={a.icon} class="size-3.5" />
                  {textOf(a.label)}
                </Button>
              ))}
            </div>
          )}
          {asking?.instruction && (
            <form
              class="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (text.trim() && !busy) void run(asking, text.trim());
              }}
            >
              <TextField
                class="min-w-0 flex-1"
                placeholder={textOf(asking.instruction)}
                aria-label={textOf(asking.label)}
                value={text}
                // Opened by the user to type in it
                autoFocus
                onInput={(e) => setText(e.currentTarget.value)}
              />
              <Button variant="primary" type="submit" disabled={!text.trim() || busy}>
                <Icon name={asking.icon} />
                {t('viewer.instructionSubmit')}
              </Button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
