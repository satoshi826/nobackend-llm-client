// What the first screen needs of image and video work: which providers make them and whether one can be used now,
// turning a mode on and off, and the tasks that make videos. The rest (models, what makes them) is in the chunk lazy.ts
// loads.
import { computed } from '@preact/signals';
import * as repo from '../../lib/db/repo';
import { ENDPOINTS } from '../../lib/providers/endpoints';
import { accountInUse } from '../../state/models';
import { updateConversation } from '../../state/conversations';
import { registerDataLoader } from '../../state/lifecycle';
import { registerTaskRunner } from '../../state/tasks';
import { attachedPathOf } from '../files';
import { loadRuntime } from './lazy';
import { fieldsOf, isOneOf, listOf, stringOf } from '../../lib/parse';

/**
 * The providers that make images (in menu order) and videos, by id: each id is also its connection and the account
 * of its key. Their adapters are in models.ts (PROVIDERS)
 */
export const IMAGE_PROVIDERS = ['venice', 'openrouter', 'gemini', 'openai', 'nanogpt', 'deepinfra', 'together'] as const;
export const VIDEO_PROVIDERS = ['venice', 'openrouter', 'gemini'] as const;
export type ImageProviderId = (typeof IMAGE_PROVIDERS)[number];
export type VideoProviderId = (typeof VIDEO_PROVIDERS)[number];

/** A provider's name, as messages and model lists give it */
export const providerName = (id: string) => (Object.hasOwn(ENDPOINTS, id) ? ENDPOINTS[id]?.name : undefined) ?? id;

/** A model as a conversation or a setting stores its choice: "provider|model" */
export const modelRef = (m: { providerId: string; id: string }) => `${m.providerId}|${m.id}`;

/** The providers in use (key set, connection on): only their models are offered */
export const readyImageProviders = computed(() => IMAGE_PROVIDERS.filter((id) => accountInUse(id)));
export const readyVideoProviders = computed(() => VIDEO_PROVIDERS.filter((id) => accountInUse(id)));
/** Image mode and the image tool need a provider in use; so does video mode */
export const imageReady = computed(() => readyImageProviders.value.length > 0);
export const videoReady = computed(() => readyVideoProviders.value.length > 0);
/** Whether a provider can be used now (its key is set) */
export const imageProviderReady = (id: string) => isOneOf(readyImageProviders.value, id);
export const videoProviderReady = (id: string) => isOneOf(readyVideoProviders.value, id);

/** Turn image mode on or off for the current conversation (or the new chat); it takes the input box over from video mode */
export const setImageMode = (on: boolean) => updateConversation(on ? { imageMode: true, videoMode: false } : { imageMode: false });
/** Turn video mode on or off for the current conversation; it takes the input box over from image mode */
export const setVideoMode = (on: boolean) => updateConversation(on ? { videoMode: true, imageMode: false } : { videoMode: false });

/** The kind of the tasks that make videos (state/tasks.ts) */
export const VIDEO_TASK = 'video';

/** The setting that listed the answers whose video was waited for, before videos were tasks: taken over once */
export const PENDING_VIDEOS = 'video:pending';
export interface PendingVideo {
  convId: string;
  messageId: string;
}
/** The pending jobs as stored (an entry without both ids is left out) */
export const pendingVideosOf = (v: unknown): PendingVideo[] =>
  listOf(v).flatMap((x) => {
    const f = fieldsOf(x);
    const convId = stringOf(f.convId);
    const messageId = stringOf(f.messageId);
    return convId === undefined || messageId === undefined ? [] : [{ convId, messageId }];
  });

registerTaskRunner(VIDEO_TASK, {
  ready: (x) => !!x.video && videoProviderReady(x.video.params.providerId),
  // Asked for, with no job to wait for: whether the provider took it is unknown
  resumable: ({ video }) => !!video && (!video.sent || !!video.job),
  run: async (x, c) => (await loadRuntime()).runVideo(x, c),
  card: (x) => ({ video: x.video }),
  // No tool starts one: without this a model offers to
  again: () => 'Only the user can start it again.',
  named: ({ video }) => ({ kind: 'video', title: video?.params.prompt ?? '' }),
  wrote(card, history) {
    const file = 'parts' in card && card.parts.find((p) => p.type === 'file');
    if (!file) return undefined;
    const about = [`${card.video?.params.duration ?? 0} s`, `${file.width ?? 0}×${file.height ?? 0}`].filter((x) => !x.startsWith('0'));
    return { path: attachedPathOf(history, file) ?? file.name, about: about.join(', ') };
  }
});
registerDataLoader(async () => {
  if ((await repo.getSetting(PENDING_VIDEOS, pendingVideosOf)).length) await (await loadRuntime()).takePendingVideos();
}, { later: true });
