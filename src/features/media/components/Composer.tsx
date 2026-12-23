// Image and video mode in the input box, one pattern for both: a chip per mode below the box (one mode at a time:
// while one is on only its chip shows, and pressing it goes back to chat), the active mode's options and model at the
// right below the box, and what it needs inside the box (the first frame of a video, the tag help of a tag model).
// The chips are on the first screen; what a mode shows and does is in the media views' chunk (lazy-views.ts), loaded when the
// browser is idle or the mode is turned on
import type { ComposerApi, ComposerMode, NewChatEntry } from '../../../components/extensions';
import type { Conversation } from '../../../lib/db/schema';
import { Bone, Chip, Icon, cx, type IconName } from '../../../components/ui';
import { currentConv } from '../../../state/screen/open';
import { imageReady, setImageMode, setVideoMode, videoReady } from '../state';
import { lazyPart, loadViews, views } from '../lazy-views';
import { t as ti } from '../image/messages';
import { t as tv } from '../video/messages';
import { t } from '../messages';

/** Image mode can be turned on: a provider makes images, and video mode does not have the input box */
const imageOffered = (conv: Conversation) => imageReady.value && !conv.videoMode;

/** On a new chat's empty screen: image mode, turned on as its chip turns it on, while it is off and can be */
export const imageEntry: NewChatEntry = {
  icon: 'image',
  label: () => ti('mode.entry'),
  shown: (conv) => !conv.imageMode && imageOffered(conv),
  run: () => void setImageMode(currentConv.peek().id, true)
};

/**
 * A mode's chip below the input box. Its text stays the same; while on (aria-pressed) it keeps the off chip's fill and
 * takes the mode's edge, as the box does (styles.css: mode-edge)
 */
function ModeChip({ mode, icon, label, on, title, onClick }: { mode: 'image' | 'video'; icon: IconName; label: string; on: boolean; title: string; onClick(): void }) {
  return (
    <Chip aria-pressed={on} aria-label={label} title={title} class={cx('swap-in mode-edge', on && 'is-on text-ink-strong')} data-mode={mode} onClick={onClick}>
      <Icon name={icon} class="size-3.5" />
      <span class="@max-[22rem]:hidden">{label}</span>
    </Chip>
  );
}

/** The mode chips: shown while a provider can make it; while one mode is on, only its chip, to turn it off */
export function MediaChips({ conv }: { conv: Conversation }) {
  const image = !!conv.imageMode;
  const video = !!conv.videoMode;
  return (
    <>
      {(image || imageOffered(conv)) && <ModeChip mode="image" icon="image" label={ti('mode.button')} on={image} title={image ? ti('mode.titleOn') : ti('mode.titleOff')} onClick={() => void setImageMode(conv.id, !image)} />}
      {(video || (videoReady.value && !image)) && <ModeChip mode="video" icon="video" label={tv('mode.button')} on={video} title={video ? tv('mode.titleOn') : tv('mode.titleOff')} onClick={() => void setVideoMode(conv.id, !video)} />}
    </>
  );
}

// What a mode shows, from the media views' chunk; while it loads, the buttons stand as bones of their shape
const buttonBone = () => <Bone class="size-8 shrink-0 rounded-full" />;
const barBone = () => <Bone class="h-7 w-20 rounded-full" />;
const ImageAbove = lazyPart((m) => m.ImageAbove);
const VideoAbove = lazyPart((m) => m.VideoNotice);
const ImageStart = lazyPart<{ api: ComposerApi }>((m) => m.ReferenceButton, buttonBone);
const ImageEnd = lazyPart((m) => m.ImageEnd);
const ImageOptions = lazyPart((m) => m.ImageOptions, barBone);
const ImageModel = lazyPart((m) => m.ImageModel, barBone);
const VideoStart = lazyPart<{ api: ComposerApi }>((m) => m.VideoStart, buttonBone);
const VideoOptions = lazyPart((m) => m.VideoOptions, barBone);
const VideoModel = lazyPart((m) => m.VideoModel, barBone);

/** Above the text: why the mode cannot send (no key, no model list), reference images and tag suggestions */
export function MediaAbove({ conv, api }: { conv: Conversation; api: ComposerApi }) {
  return conv.imageMode ? <ImageAbove api={api} /> : conv.videoMode ? <VideoAbove /> : null;
}

/** Tag suggestions take the keys they handle while image mode is on */
export const mediaKeys = (e: KeyboardEvent, api: ComposerApi) => !!views.value?.tagKeys(e, api);

/** Hand the images among files dropped or pasted to a mode; false when there are none (the box then leaves them) */
function takeImages(files: File[], take: (images: File[]) => void): boolean {
  const images = files.filter((f) => f.type.startsWith('image/'));
  if (images.length) take(images);
  return images.length > 0;
}

export function mediaMode(conv: Conversation): ComposerMode | null {
  // Sending waits for the chunk: it says whether the model and the prompt can go
  const v = views.value;
  if (conv.imageMode)
    return {
      id: 'image',
      sendLabel: t('mode.generate'),
      sendIcon: 'sparkle',
      placeholder: ti('mode.placeholder'),
      touchPlaceholder: ti('mode.touchPlaceholder'),
      ready: imageReady.value && !!v?.imageModeReady(conv),
      send: async (text, conv) => (await loadViews()).sendImagePrompt(conv, text),
      leave: () => setImageMode(conv.id, false),
      // Images dropped or pasted into the box become reference images
      takeFiles: (files) => takeImages(files, (images) => void loadViews().then((m) => m.addReferenceFiles(images))),
      Start: ImageStart,
      End: ImageEnd,
      Options: ImageOptions,
      Model: ImageModel
    };
  if (conv.videoMode)
    return {
      id: 'video',
      sendLabel: t('mode.generate'),
      sendIcon: 'sparkle',
      placeholder: tv('mode.placeholder'),
      touchPlaceholder: tv('mode.touchPlaceholder'),
      ready: videoReady.value && !!v?.currentVideoModel.value,
      send: async (text, conv) => (await loadViews()).sendVideoPrompt(conv, text),
      leave: () => setVideoMode(conv.id, false),
      // An image dropped or pasted into the box becomes the first frame
      takeFiles: (files) => takeImages(files, ([first]) => {
          if (first) void loadViews().then((m) => m.pickFirstFrame(first));
        }),
      Start: VideoStart,
      Options: VideoOptions,
      Model: VideoModel
    };
  return null;
}
