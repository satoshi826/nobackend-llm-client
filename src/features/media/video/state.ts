// Video generation: video mode's model list, options and price, and jobs.
// A job runs for minutes: it is saved on its answer as soon as the provider takes it, so waiting goes on after a
// reload (Gemini answers in one request and cannot be resumed). Stopping only stops waiting, and so does a check
// that keeps failing (network, the provider's own trouble): the answer keeps the job, and waiting can start again
// from it. Videos are stored as files (lib/db/files.ts).
import { computed, effect, signal } from '@preact/signals';
import * as repo from '../../../lib/db/repo';
import type { Conversation, MessageRecord } from '../../../lib/db/schema';
import type { VideoParams, VideoResult } from '../records';
import { readBytes, storeBytes } from '../../../lib/db/files';
import { folderPath } from '../../../lib/db/catalog';
import { baseName } from '../../../lib/paths';
import { isAbort, ProviderFailure } from '../../../lib/providers/errors';
import { keyReady } from '../../../state/keys';
import { recordUsage } from '../../../state/request-helpers';
import { conversations, currentConv, currentId, messages, persistDraft, saveMessage, showMessage, updateConversation } from '../../../state/conversations';
import { beginRun, endRun } from '../../../state/runs';
import { cancelSuggestions } from '../../../state/suggestions';
import { showToast } from '../../../state/ui';
import { isDone, videoModelInfoOf, type VideoDone, type VideoModelInfo, type VideoProvider } from './providers/types';
import { posterOf } from './poster';
import { callContext, mediaModels, messageErrorOf, PROVIDERS } from '../models';
import { MediaApiError } from '../api';
import { modelRef, PENDING_VIDEOS, pendingVideosOf, readyVideoProviders, setVideoMode, videoProgress, videoReady } from '../state';
import { setVideoDefaults, videoSettings } from './settings';
import { t } from './messages';

const videos = mediaModels<VideoModelInfo, VideoProvider>({
  providers: PROVIDERS.video,
  ready: readyVideoProviders,
  cacheKey: (id) => `cache:videoModels:${id}`,
  parseModel: videoModelInfoOf,
  text: { unsupported: (id) => t('err.unsupportedProvider', { id }), needKey: () => t('bar.needKey') }
});
export const {
  providerOf: videoProviderOf,
  models: videoModels,
  error: videoModelsError,
  load: loadVideoModels,
  loaded: loadedVideoModels,
  modelOf: videoModelOf,
  privacyLabelOf,
  ensureKey: ensureVideoKey
} = videos;

// ---- video mode ----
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
  return fits(videos.byRef(currentConv.value.videoModel)) ?? fits(videoModelOf(d.providerId || undefined, d.model || undefined)) ?? list[0];
});

/** Choose the model for this conversation, and remember it as the default for new ones */
export async function chooseVideoModel(m: VideoModelInfo) {
  await updateConversation({ videoModel: modelRef(m) });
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
    const usd = await videos
      .providerFor(p.providerId)
      .quote(p, m, callContext(p.providerId))
      .catch(() => undefined);
    if (modeQuote.peek().key === key) modeQuote.value = { key, usd, asking: false };
  }, 400);
});

/** Start video mode from an image: video mode with it as the first frame */
export async function makeVideoFrom(fileId: string, name?: string) {
  firstFrame.value = { fileId, name };
  await setVideoMode(true);
}

// ---- jobs ----
let pendingWrites = Promise.resolve();
/** One change at a time (jobs finishing together must not drop each other's entry) */
function setPending(convId: string, messageId: string, on: boolean): Promise<void> {
  pendingWrites = pendingWrites.then(async () => {
    const list = (await repo.getSetting(PENDING_VIDEOS, pendingVideosOf)).filter((x) => x.messageId !== messageId);
    await repo.setSetting(PENDING_VIDEOS, on ? [...list, { convId, messageId }] : list);
  });
  return pendingWrites;
}

/** Send a video prompt from the input box */
export async function sendVideoPrompt(prompt: string) {
  if (!prompt.trim() || !ensureVideoKey()) return;
  if (!videoModels.value.length) await loadVideoModels();
  const p = modeParams(prompt.trim());
  if (!p.model) {
    showToast(t('err.modelsFailed'), 'error');
    return;
  }
  if (!ensureVideoKey(p.providerId)) return;
  cancelSuggestions();
  const conv = await persistDraft(prompt);
  const user: MessageRecord = {
    id: repo.newId(),
    conversationId: conv.id,
    parentId: currentConv.value.currentLeafId,
    role: 'user',
    parts: [{ type: 'text', text: prompt.trim() }],
    createdAt: Date.now(),
    status: 'done',
    videoRequest: p
  };
  await saveMessage(user);
  firstFrame.value = null;
  await runVideoJob(conv.id, user.id);
}

/** An answer that makes a video */
type VideoMessage = MessageRecord & { video: VideoResult };

/** Make a video for a user message (sending, regenerating) */
export async function runVideoJob(convId: string, userMsgId: string, override: Partial<VideoParams> = {}) {
  const conv = conversations.value.find((c) => c.id === convId);
  const user = messages.value.find((m) => m.id === userMsgId);
  if (!conv || !user?.videoRequest) return;
  const p: VideoParams = { ...user.videoRequest, ...override };
  if (!ensureVideoKey(p.providerId)) return;
  const ctrl = beginRun(conv.id);
  if (!ctrl) return;
  const draft: VideoMessage = {
    id: repo.newId(),
    conversationId: conv.id,
    parentId: user.id,
    role: 'assistant',
    parts: [],
    createdAt: Date.now(),
    status: 'streaming',
    meta: { providerId: p.providerId, model: p.model },
    video: { params: p }
  };
  try {
    await saveMessage(draft);
    await updateConversation({ currentLeafId: draft.id, updatedAt: Date.now() }, conv.id);
  } catch (e) {
    endRun(conv.id);
    throw e;
  }
  await follow(conv, draft, ctrl);
}

/** Wait again for an answer whose waiting was stopped or cut by a reload */
export async function resumeVideoJob(messageId: string) {
  const m = messages.value.find((x) => x.id === messageId);
  const conv = m && conversations.value.find((c) => c.id === m.conversationId);
  if (!m?.video?.job || !conv || !ensureVideoKey(m.video.params.providerId)) return;
  await follow(conv, { ...m, video: m.video, status: 'streaming', error: undefined });
}

/**
 * An error that says nothing about the job itself: the network, rate limits, the provider's server trouble, or the
 * key (the job finishes once the key works again)
 */
function transient(e: unknown): boolean {
  if (!(e instanceof ProviderFailure)) return !isAbort(e);
  const { kind, status } = e.error;
  return ['network-or-cors', 'rate-limit', 'overloaded', 'timeout', 'auth'].includes(kind) || (kind === 'server' && status !== undefined && status >= 500);
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), reject(new DOMException('aborted', 'AbortError'))), { once: true });
  });

/** Run (or go on with) an answer's job until the video is stored, the job fails, or the user stops waiting */
async function follow(conv: Conversation, msg: VideoMessage, ctrl = beginRun(conv.id)) {
  if (!ctrl) return;
  const p = msg.video.params;
  const provider = videos.providerFor(p.providerId);
  let cur = msg;
  const show = (m: VideoMessage) => {
    cur = m;
    showMessage(m);
  };
  show(cur);
  try {
    const ctx = callContext(p.providerId, ctrl.signal);
    const model = videoModelOf(p.providerId, p.model);
    let done: VideoDone | undefined;
    if (!cur.video.job) {
      // The price shown before sending, recorded unless the provider reports what it charged
      const quote = await provider.quote(p, model, ctx).catch(() => undefined);
      const frame = p.startFileId ? await readBytes(p.startFileId) : null;
      const last = p.endFileId ? await readBytes(p.endFileId) : null;
      if ((p.startFileId && !frame) || (p.endFileId && !last)) throw new ProviderFailure({ kind: 'bad-request', message: t('err.noFrame') });
      const started = await provider.start(p, model, { first: frame, last }, ctx);
      const video = { ...cur.video, costUsd: quote, costEstimated: !provider.quoteIsPrice };
      if (isDone(started)) {
        done = started;
        cur = { ...cur, video };
      } else {
        // Saved at once: from here on the job can be waited for again after a reload
        cur = { ...cur, video: { ...video, job: started } };
        await saveMessage(cur);
        if (!conv.temporary) await setPending(conv.id, cur.id, true);
      }
    }
    let failures = 0;
    while (!done) {
      const job = cur.video.job;
      // A provider that answers in one request has no job to ask about
      if (!job || !provider.check) throw new ProviderFailure({ kind: 'server', message: t('err.noVideo') });
      try {
        const r = await provider.check(job, ctx);
        failures = 0;
        if (isDone(r)) done = r;
        else if (r.progress !== undefined) videoProgress.value = { ...videoProgress.value, [cur.id]: r.progress };
      } catch (e) {
        // A check that fails for a while (offline, the provider's trouble) does not end the job, which keeps running there
        if (!transient(e) || ++failures >= 5) throw e;
      }
      if (!done) await sleep((provider.pollSeconds ?? 10) * 1000, ctrl.signal);
    }
    const part = await storeVideo(conv, cur.id, done.video);
    const costUsd = done.costUsd ?? cur.video.costUsd;
    const costEstimated = done.costUsd === undefined && cur.video.costEstimated;
    cur = { ...cur, parts: [part], status: 'done', video: { ...cur.video, job: undefined, costUsd, costEstimated } };
    recordUsage({ id: repo.newId(), conversationId: conv.id, providerId: p.providerId, model: p.model, kind: 'video', costUsd, costEstimated, temporary: conv.temporary });
  } catch (e) {
    if (ctrl.signal.aborted) cur = { ...cur, status: 'aborted' };
    else {
      // A job the provider failed or refused is over; one that could not be checked may still finish (waited for again)
      const job = transient(e) ? cur.video.job : undefined;
      const suggested = e instanceof MediaApiError ? e.suggestion?.model : undefined;
      cur = { ...cur, status: 'error', error: messageErrorOf(e), video: { ...cur.video, job, ...(suggested ? { suggestedModel: suggested } : {}) } };
    }
  } finally {
    endRun(conv.id, cur);
    const { [cur.id]: _, ...rest } = videoProgress.value;
    videoProgress.value = rest;
  }
  await saveMessage(cur);
  // No longer waited for (done, failed, or stopped: waiting again is the user's choice)
  if (!conv.temporary) await setPending(conv.id, cur.id, false);
  await updateConversation({ updatedAt: Date.now() }, conv.id);
}

/** Store a finished video (with a frame for its thumbnail) and return its file part */
async function storeVideo(conv: Conversation, messageId: string, video: Blob) {
  const blob = video.type.startsWith('video/') ? video : new Blob([video], { type: 'video/mp4' });
  const { poster, width, height } = await posterOf(blob);
  const fileId = repo.newId();
  // In the chat's working folder (the top without one), named by the time it is saved
  const { path } = await storeBytes({ id: fileId, conversationId: conv.id, messageId, mime: blob.type, origin: { kind: 'made' }, folder: folderPath(conv.workDirId) }, blob, !!conv.temporary, poster ?? undefined);
  return { type: 'file' as const, fileId, name: baseName(path), mimeType: blob.type, ...(width ? { width, height } : {}) };
}

/** Go on waiting for the jobs a reload (or locking) cut (state.ts asks once the data can be read) */
export async function resumeVideoJobs() {
  for (const { convId, messageId } of await repo.getSetting(PENDING_VIDEOS, pendingVideosOf)) {
    const conv = conversations.value.find((c) => c.id === convId);
    const m = conv && (await repo.listMessages(convId)).find((x) => x.id === messageId);
    if (!conv || !m?.video?.job || !keyReady(m.video.params.providerId)) {
      await setPending(convId, messageId, false);
      continue;
    }
    void follow(conv, { ...m, video: m.video, status: 'streaming' });
  }
}
