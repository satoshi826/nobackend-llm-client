// Making images and videos: image mode and video mode in the input box (one pattern for both), their answers, the
// generate_image tool, Settings → 画像, and what the viewer makes from an image. Importing this module registers what
// shows them with the core through extension points, and their logic (logic.ts); showing and deleting stored images and
// videos is the core's (components/media). The first screen gets only this registration and what the history shows
// (answers, tool cards); the rest is two chunks, the views (lazy-views.ts) and what runs the work (lazy.ts), loaded when
// the browser is idle after startup or when first used.
import './logic';
import {
  registerAssistantExtra,
  registerComposerAddon,
  registerConnectionFeature,
  registerSettingsTab,
  registerTaskView,
  registerToolView,
  registerUserMessageExtra
} from '../../components/extensions';
import { SettingsPanelPlaceholder } from '../../components/placeholders';
import { currentConv } from '../../state/screen/open';
import { registerDownloadTransform, registerPromptSource } from '../../state/screen/media';
import { imageEntry, MediaAbove, MediaChips, mediaKeys, mediaMode } from './components/Composer';
import { ImageAnswer, ImageFooter, ReplyImages, UserMediaRequest, VideoAnswer, VideoFooter } from './components/Answer';
import { ImageToolDetail } from './components/ToolDetail';
import { registerMediaActions } from './actions';
import { GENERATE_IMAGE } from './image/tool';
import { parseImageToolDetails } from './image/tool-details';
import { imageSettings } from './image/settings';
import { imageCount, t as ti } from './image/messages';
import { t as tv } from './video/messages';
import { IMAGE_PROVIDERS, VIDEO_PROVIDERS, VIDEO_TASK } from './state';
import { runtime } from './lazy';
import { lazyPart, loadViews, views } from './lazy-views';
import { isOneOf } from '../../lib/parse';

registerComposerAddon({
  id: 'media',
  alwaysShown: true,
  Button: MediaChips,
  Above: MediaAbove,
  onKeyDown: mediaKeys,
  mode: mediaMode,
  entry: imageEntry
});
registerAssistantExtra({ id: 'images', Component: ImageAnswer, owns: (m) => !!m.image, Footer: ImageFooter });
registerAssistantExtra({ id: 'video', Component: VideoAnswer, owns: (m) => !!m.video, Footer: VideoFooter });
// Images a chat model put in its reply (native image output; stored by state/media.ts)
registerAssistantExtra({ id: 'reply-images', Component: ReplyImages });
registerTaskView({
  kind: VIDEO_TASK,
  icon: 'video',
  label: () => tv('task.label'),
  doing: () => tv('answer.making'),
  summary: ({ video: v }) => (v ? tv('task.summary', { model: runtime.value?.videoModelOf(v.params.providerId, v.params.model)?.name ?? v.params.model, prompt: v.params.prompt }) : ''),
  stopNote: (x) => (x.video?.sent ? tv('task.stopNote') : undefined)
});
registerUserMessageExtra(UserMediaRequest);
registerToolView({
  names: [GENERATE_IMAGE],
  label: () => ti('tool.label'),
  icon: 'image',
  editableField: { key: 'prompt', label: () => ti('tool.promptField') },
  // The views load as the request is made (lazy-views.ts), so they are here by the time the call asks
  approvalNote: (p) => views.value?.imageToolNote(currentConv.value, p.input) ?? '',
  doneStatus: (p) => imageCount(parseImageToolDetails(p.uiDetails).fileIds?.length ?? 0),
  Detail: ImageToolDetail
});
registerSettingsTab({ id: 'images', label: () => ti('settings.title'), icon: 'image', Component: lazyPart((m) => m.ImageSettings, SettingsPanelPlaceholder) });
registerConnectionFeature({ id: 'images', label: () => ti('settings.title'), icon: 'image', offeredBy: (id) => isOneOf(IMAGE_PROVIDERS, id) });
registerConnectionFeature({ id: 'video', label: () => tv('mode.button'), icon: 'video', offeredBy: (id) => isOneOf(VIDEO_PROVIDERS, id) });
registerMediaActions();
registerDownloadTransform(async (f, blob) => (f.kind === 'image' && f.messageId && imageSettings.value.value.downloadParameters ? (await loadViews()).withImageParameters(f, blob) : blob));
registerPromptSource((m) => m.image?.params.prompt || m.video?.params.prompt);
