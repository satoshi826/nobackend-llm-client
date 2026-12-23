// Video mode, in the open conversation: the frames it starts from, its model, options and price, and sending a prompt
import { computed, effect, signal } from '@preact/signals';
import { storeBytes } from '../../../lib/db/files';
import * as repo from '../../../lib/db/repo';
import type { Conversation, MessageRecord } from '../../../lib/db/schema';
import { saveConversation, saveMessage, updateConversation } from '../../../state/conversations';
import { currentConv, currentId } from '../../../state/screen/open';
import { cancelSuggestions } from '../../../state/suggestions';
import { showToast } from '../../../state/toast';
import { callContext } from '../models';
import type { VideoParams } from '../records';
import { modelRef, setVideoMode, videoReady } from '../state';
import { t } from './messages';
import type { VideoModelInfo } from './providers/types';
import { setVideoDefaults, videoSettings } from './settings';
import { ensureVideoKey, loadVideoModels, startVideo, videoByRef, videoModelOf, videoModels, videoProviderFor } from './state';

/** The first frame chosen in video mode (an image of the Files tab); models are then those that start from an image */
export const firstFrame = signal<{ fileId: string; name?: string } | null>(null);

/** The last frame, after the first, for models that take one */
export const lastFrame = signal<{ fileId: string; name?: string } | null>(null);
/** The seed and the negative prompt typed in video mode's options, used by the models that take them (not saved) */
export const videoExtras = signal<{ seed: string; negativePrompt: string }>({ seed: '', negativePrompt: '' });

/** Use an image from the user's device as a frame: kept in the Files tab like any file brought into the chat (a temporary chat's in memory) */
async function storeFrame(file: File): Promise<{ fileId: string; name: string }> {
  const id = repo.newId();
  const conv = currentConv.peek();
  await storeBytes({ id, mime: file.type, origin: { kind: 'upload' }, conversationId: conv.id, name: file.name }, file, !!conv.temporary);
  return { fileId: id, name: file.name };
}
export async function pickFirstFrame(file: File) {
  firstFrame.value = await storeFrame(file);
}
export async function pickLastFrame(file: File) {
  lastFrame.value = await storeFrame(file);
}
// The frames belong to the conversation and the video mode they were chosen in; a last frame goes with its first
effect(() => {
  void currentId.value;
  firstFrame.value = null;
});
const videoModeOn = computed(() => !!currentConv.value.videoMode);
effect(() => {
  if (!videoModeOn.value) firstFrame.value = null;
});
effect(() => {
  if (!firstFrame.value) lastFrame.value = null;
});

/** Models for what video mode starts from: a prompt alone, or a first frame */
export const offeredModels = computed(() => videoModels.value.filter((m) => !m.offline && (firstFrame.value ? m.input !== 'text' : m.input !== 'image')));

/** The model video mode uses: the conversation's choice, else the default, when it fits its start; else the first that does */
export const currentVideoModel = computed(() => {
  const list = offeredModels.value;
  const d = videoSettings.value.value.videoDefaults;
  const fits = (m: VideoModelInfo | undefined) => (m && list.includes(m) ? m : undefined);
  return fits(videoByRef(currentConv.value.videoModel)) ?? fits(videoModelOf(d.providerId || undefined, d.model || undefined)) ?? list[0];
});

/** Choose the model for this conversation, and remember it as the default for new ones */
export async function chooseVideoModel(m: VideoModelInfo) {
  await updateConversation({ videoModel: modelRef(m) }, currentConv.peek().id);
  await setVideoDefaults({ providerId: m.providerId, model: m.id });
}

/** The saved choice when the model offers it, else its first */
const pick = (list: string[], want: string): string | undefined => (list.includes(want) ? want : list[0]);
/** The length closest to the saved one */
const nearest = (list: number[], want: number): number => list.reduce((best, n) => (Math.abs(n - want) < Math.abs(best - want) ? n : best), list[0] ?? want);

/** Parameters for a request from video mode: the saved choices, fitted to what the model offers */
export function modeParams(prompt: string): VideoParams {
  const d = videoSettings.value.value.videoDefaults;
  const x = videoExtras.value;
  const m = currentVideoModel.value;
  return {
    providerId: m?.providerId ?? '',
    model: m?.id ?? '',
    prompt,
    duration: nearest(m?.durations ?? [], d.duration),
    resolution: pick(m?.resolutions ?? [], d.resolution),
    aspectRatio: firstFrame.value ? undefined : pick(m?.aspects ?? [], d.aspectRatio),
    audio: m?.audio === 'optional' ? d.audio : m?.audio === 'always',
    startFileId: firstFrame.value?.fileId,
    ...(m?.lastFrame && firstFrame.value && lastFrame.value ? { endFileId: lastFrame.value.fileId } : {}),
    ...(m?.seed && /^-?\d+$/.test(x.seed.trim()) ? { seed: Number(x.seed.trim()) } : {}),
    ...(m?.negativePrompt && x.negativePrompt.trim() ? { negativePrompt: x.negativePrompt.trim() } : {})
  };
}

/** The price of video mode's request: undefined while asking or unknown */
export const modeQuote = signal<{ key: string; usd?: number; asking: boolean }>({ key: '', asking: false });
let quoteTimer: ReturnType<typeof setTimeout> | undefined;
effect(() => {
  if (!currentConv.value.videoMode || !videoReady.value) return;
  const p = modeParams('');
  const m = videoModelOf(p.providerId, p.model);
  // What the price does not depend on is left out (typing a negative prompt asks nothing)
  const key = JSON.stringify({ ...p, startFileId: undefined, endFileId: undefined, seed: undefined, negativePrompt: undefined });
  if (!m || modeQuote.peek().key === key) return;
  modeQuote.value = { key, asking: true };
  clearTimeout(quoteTimer);
  // Asked once the choices settle (Venice answers through the vault)
  quoteTimer = setTimeout(async () => {
    const usd = await videoProviderFor(p.providerId)
      .quote(p, m, callContext(p.providerId))
      .catch(() => undefined);
    if (modeQuote.peek().key === key) modeQuote.value = { key, usd, asking: false };
  }, 400);
});

/** Start video mode from an image: video mode with it as the first frame */
export async function makeVideoFrom(fileId: string, name?: string) {
  firstFrame.value = { fileId, name };
  await setVideoMode(currentConv.peek().id, true);
}

/** Send a video prompt from the input box */
export async function sendVideoPrompt(chat: Conversation, prompt: string) {
  if (!prompt.trim() || !ensureVideoKey()) return;
  if (!videoModels.value.length) await loadVideoModels();
  const p = modeParams(prompt.trim());
  if (!p.model) {
    showToast(t('err.modelsFailed'), 'error');
    return;
  }
  if (!ensureVideoKey(p.providerId)) return;
  cancelSuggestions(chat.id);
  const conv = await saveConversation(chat, prompt);
  const user: MessageRecord = {
    id: repo.newId(),
    conversationId: conv.id,
    parentId: conv.currentLeafId,
    role: 'user',
    parts: [{ type: 'text', text: prompt.trim() }],
    createdAt: Date.now(),
    status: 'done',
    videoRequest: p
  };
  await saveMessage(user);
  firstFrame.value = null;
  await startVideo(conv.id, user.id);
}
