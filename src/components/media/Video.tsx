// A video in an answer, or on the card of the task that made it
import { useState } from 'preact/hooks';
import { Icon, Spinner } from '../ui';
import { t } from './messages';
import { singleBox } from './Thumb';
import { useBlobUrl } from './urls';

/** Its poster first; the video itself (megabytes) only once it is played. file: none once it was deleted */
export function VideoFile({ file }: { file: { fileId: string; width?: number; height?: number } | undefined }) {
  const [playing, setPlaying] = useState(false);
  const poster = useBlobUrl(file?.fileId, 'thumb');
  const src = useBlobUrl(playing ? file?.fileId : undefined);
  // The box keeps the video's shape (stored with it), so nothing moves when it starts
  const box = singleBox(file?.width ?? 16, file?.height ?? 9);
  if (!file) return <p class="text-sm text-muted">{t('video.deleted')}</p>;
  if (playing && src === null) return <p class="text-sm text-muted">{t('video.missing')}</p>;
  if (playing && src) return <video src={src} poster={poster ?? undefined} controls autoPlay playsInline class="block rounded-lg bg-black" style={box} />;
  return (
    <button type="button" class="group relative block overflow-hidden rounded-lg bg-black" style={box} onClick={() => setPlaying(true)} aria-label={t('video.play')}>
      {poster && <img src={poster} alt="" class="h-full w-full object-contain" />}
      <span class="absolute inset-0 grid place-items-center">
        <span class="grid size-12 place-items-center rounded-full bg-black/50 text-white backdrop-blur-sm transition group-hover:bg-black/70">
          {playing ? <Spinner class="size-5" /> : <Icon name="play" class="size-5" />}
        </span>
      </span>
    </button>
  );
}
