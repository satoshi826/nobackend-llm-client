// Image and video mode in the input box, one pattern for both: a chip per mode below the box (one mode at a time:
// while one is on only its chip shows, and pressing it goes back to chat), the active mode's options and model at the
// right below the box, and what it needs inside the box (the first frame of a video, the tag help of a tag model)
import type { ComposerApi, ComposerMode, NewChatEntry } from '../../../components/extensions';
import type { Conversation } from '../../../lib/db/schema';
import { draftOf } from '../../../state/drafts';
import { currentImageModel, imageReady, promptUse, setImageMode } from '../image/models';
import { addReferenceFiles, modeReferencesFor } from '../image/references';
import { modeParams as imageParams, sendImagePrompt } from '../image/requests';
import { t as ti } from '../image/messages';
import { currentVideoModel, pickFirstFrame, sendVideoPrompt, setVideoMode, videoReady } from '../video/state';
import { t as tv } from '../video/messages';
import { ImageEnd, ImageModel, ImageNotice, ImageOptions } from './ImageMode';
import { VideoModel, VideoNotice, VideoOptions, VideoStart } from './VideoMode';
import { TagSuggestions } from './TagSuggestions';
import { ModeChip } from './Mode';
import { ReferenceButton, ReferenceStrip } from './References';
import { t } from '../messages';

/** Image mode can be turned on: a provider makes images, and video mode does not have the input box */
const imageOffered = (conv: Conversation) => imageReady.value && !conv.videoMode;

/** On a new chat's empty screen: image mode, turned on as its chip turns it on, while it is off and can be */
export const imageEntry: NewChatEntry = {
  icon: 'image',
  label: () => ti('mode.entry'),
  shown: (conv) => !conv.imageMode && imageOffered(conv),
  run: () => void setImageMode(true)
};

/** The mode chips: shown while a provider can make it; while one mode is on, only its chip, to turn it off */
export function MediaChips({ conv }: { conv: Conversation }) {
  const image = !!conv.imageMode;
  const video = !!conv.videoMode;
  return (
    <>
      {(image || imageOffered(conv)) && <ModeChip mode="image" icon="image" label={ti('mode.button')} on={image} title={image ? ti('mode.titleOn') : ti('mode.titleOff')} onClick={() => void setImageMode(!image)} />}
      {(video || (videoReady.value && !image)) && <ModeChip mode="video" icon="video" label={tv('mode.button')} on={video} title={video ? tv('mode.titleOn') : tv('mode.titleOff')} onClick={() => void setVideoMode(!video)} />}
    </>
  );
}

/** Above the text: why the mode cannot send (no key, no model list), and tag suggestions */
export function MediaAbove({ conv, api }: { conv: Conversation; api: ComposerApi }) {
  if (conv.imageMode)
    return (
      <>
        <ImageNotice />
        <ReferenceStrip />
        <TagSuggestions api={api} />
      </>
    );
  return conv.videoMode ? <VideoNotice /> : null;
}

/** A prompt over its model's limit is not sent (the count beside the text says why) */
function promptTooLong(text: string) {
  const use = promptUse(imageParams(text.trim()));
  return !!use && use.n > use.limit;
}

/** Hand the images among files dropped or pasted to a mode; false when there are none (the box then leaves them) */
function takeImages(files: File[], take: (images: File[]) => void): boolean {
  const images = files.filter((f) => f.type.startsWith('image/'));
  if (images.length) take(images);
  return images.length > 0;
}

export function mediaMode(conv: Conversation): ComposerMode | null {
  if (conv.imageMode)
    return {
      id: 'image',
      sendLabel: t('mode.generate'),
      sendIcon: 'sparkle',
      placeholder: ti('mode.placeholder'),
      touchPlaceholder: ti('mode.touchPlaceholder'),
      ready: imageReady.value && !!currentImageModel.value && !promptTooLong(draftOf(conv.id).text) && !modeReferencesFor(currentImageModel.value).trouble,
      send: (text) => sendImagePrompt(text),
      leave: () => setImageMode(false),
      // Images dropped or pasted into the box become reference images
      takeFiles: (files) => takeImages(files, (images) => void addReferenceFiles(images)),
      Start: ReferenceButton,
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
      ready: videoReady.value && !!currentVideoModel.value,
      send: (text) => sendVideoPrompt(text),
      leave: () => setVideoMode(false),
      // An image dropped or pasted into the box becomes the first frame
      takeFiles: (files) => takeImages(files, (images) => void pickFirstFrame(images[0])),
      Start: VideoStart,
      Options: VideoOptions,
      Model: VideoModel
    };
  return null;
}
