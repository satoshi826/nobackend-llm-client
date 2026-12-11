// What the first screen needs of image and video work: which providers make them and whether one can be used now,
// turning a mode on and off, how far each video job is, and waiting again for the jobs a reload cut. The rest
// (models, jobs) is in the chunk lazy.ts loads.
import { computed, effect, signal } from '@preact/signals';
import * as repo from '../../lib/db/repo';
import { ENDPOINTS } from '../../lib/providers/endpoints';
import { accountInUse } from '../../state/models';
import { dataLock } from '../../state/lock';
import { conversations, updateConversation } from '../../state/conversations';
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
/** Whether a provider can be used now (its key is set and unlocked) */
export const imageProviderReady = (id: string) => isOneOf(readyImageProviders.value, id);
export const videoProviderReady = (id: string) => isOneOf(readyVideoProviders.value, id);

/** Turn image mode on or off for the current conversation (or the new chat); it takes the input box over from video mode */
export const setImageMode = (on: boolean) => updateConversation(on ? { imageMode: true, videoMode: false } : { imageMode: false });
/** Turn video mode on or off for the current conversation; it takes the input box over from image mode */
export const setVideoMode = (on: boolean) => updateConversation(on ? { videoMode: true, imageMode: false } : { videoMode: false });

/** How far each running video job is (0–1), by answer id */
export const videoProgress = signal<Record<string, number>>({});

/** Answers whose video job is waited for (their ids), so waiting goes on after a reload */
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

// After a reload (or unlocking), waiting goes on for the jobs that were running
let resumed = false;
effect(() => {
  const open = dataLock.value === 'none' || dataLock.value === 'unlocked';
  if (resumed || !open || !videoReady.value || !conversations.value.length) return;
  resumed = true;
  void repo.getSetting(PENDING_VIDEOS, pendingVideosOf).then(async (pending) => {
    if (pending.length) await (await loadRuntime()).resumeVideoJobs();
  });
});
