// Video generation: video mode's model list, options and price, and the tasks that make videos (state/tasks.ts).
// The provider's job is saved on its task as soon as the provider takes it, so waiting goes on after a reload (Gemini
// answers in one request and cannot be waited for again). Stopping only stops waiting, and so does a check that keeps
// failing (network, the provider's own trouble): the card keeps the job, and waiting can start again from it. Videos
// are stored as files (lib/db/files.ts).
import { computed, effect, signal } from '@preact/signals';
import * as repo from '../../../lib/db/repo';
import type { Conversation, MessageRecord, TaskRecord } from '../../../lib/db/schema';
import type { VideoParams, VideoResult } from '../records';
import { getFile, readBytes, storeBytes } from '../../../lib/db/files';
import { folderPath } from '../../../lib/db/catalog';
import { userPath } from '../../../lib/model-path';
import { baseName, isInside } from '../../../lib/paths';
import { isAbort, ProviderFailure } from '../../../lib/providers/errors';
import { recordUsage } from '../../../state/request-helpers';
import { conversations, saveConversation, saveMessage, updateConversation } from '../../../state/conversations';
import { currentConv, currentId } from '../../../state/screen/open';
import { beginRun, endRun } from '../../../state/runs';
import { startTask, type TaskContext, type TaskResult } from '../../../state/tasks';
import { cancelSuggestions } from '../../../state/suggestions';
import { showToast } from '../../../state/ui';
import { isDone, videoModelInfoOf, type VideoDone, type VideoModelInfo, type VideoProvider } from './providers/types';
import { posterOf } from './poster';
import { callContext, mediaModels, messageErrorOf, PROVIDERS } from '../models';
import { MediaApiError } from '../api';
import { modelRef, PENDING_VIDEOS, pendingVideosOf, readyVideoProviders, setVideoMode, VIDEO_TASK, videoReady } from '../state';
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
  await setVideoMode(currentConv.peek().id, true);
}

// ---- tasks ----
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

/** Start making a video for a user message (sending, regenerating): a task with its card as the message's answer */
export async function startVideo(convId: string, userMsgId: string, override: Partial<VideoParams> = {}) {
  const user = await repo.getMessage(userMsgId);
  if (!conversations.value.some((c) => c.id === convId) || !user?.videoRequest) return;
  const p: VideoParams = { ...user.videoRequest, ...override };
  if (!ensureVideoKey(p.providerId)) return;
  // While its card is put in the conversation only: the video is made beside what is written there
  if (!beginRun(convId)) return;
  try {
    const card: MessageRecord = {
      id: repo.newId(),
      conversationId: convId,
      parentId: user.id,
      role: 'assistant',
      parts: [],
      createdAt: Date.now(),
      status: 'done',
      meta: { providerId: p.providerId, model: p.model },
      video: { params: p }
    };
    await startTask(videoTask(card, repo.newId(), { params: p }), card);
    await updateConversation({ currentLeafId: card.id, updatedAt: Date.now() }, convId);
  } finally {
    endRun(convId);
  }
}

const videoTask = (card: MessageRecord, id: string, video: VideoResult): TaskRecord => ({
  id,
  kind: VIDEO_TASK,
  conversationId: card.conversationId,
  messageId: card.id,
  createdAt: Date.now(),
  fileId: repo.newId(),
  video
});

/** Wait again for a video whose waiting was stopped or kept failing: its task goes on under its number */
export async function waitAgain(messageId: string) {
  const m = await repo.getMessage(messageId);
  if (m?.video?.job && ensureVideoKey(m.video.params.providerId)) await waitFor(m, m.video);
}

function waitFor(m: MessageRecord, video: VideoResult) {
  // As it is now, asked for (an answer stored before videos were tasks may not say so)
  const { error: _error, ...card } = m;
  return startTask(videoTask(m, m.task?.id ?? repo.newId(), { ...video, sent: true }), { ...card, status: 'done', video: { params: video.params } });
}

/** The videos waited for when the app was last closed, before they were tasks (a list in the settings), go on as tasks */
export async function takePendingVideos() {
  for (const { convId, messageId } of await repo.getSetting(PENDING_VIDEOS, pendingVideosOf)) {
    const m = await repo.getMessage(messageId);
    if (m?.video?.job && !m.task && conversations.value.some((c) => c.id === convId)) await waitFor(m, m.video);
  }
  await repo.setSetting(PENDING_VIDEOS, []);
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

/** Run a video's task from where it is, until the video is stored or the provider failed it */
export async function runVideo(first: TaskRecord, c: TaskContext): Promise<TaskResult> {
  let task = first;
  const conv = conversations.peek().find((x) => x.id === first.conversationId);
  const v = first.video;
  if (!conv || !v) throw new Error('A video task without its conversation or its request');
  const p = v.params;
  let video = v;
  const save = (next: VideoResult) => {
    video = next;
    return c.save((task = { ...task, video }));
  };
  // Stored before the app was closed: all that was left is to say so
  const made = await getFile(task.fileId);
  try {
    let done: VideoDone | undefined;
    if (!made) {
      const provider = videos.providerFor(p.providerId);
      const ctx = callContext(p.providerId, c.signal);
      if (!video.job) {
        // What the provider's model takes is in the list
        if (!videoModels.value.length) await loadVideoModels();
        const model = videoModelOf(p.providerId, p.model);
        // The price shown before sending, recorded unless the provider reports what it charged
        const quote = await provider.quote(p, model, ctx).catch(() => undefined);
        const frame = p.startFileId ? await readBytes(p.startFileId) : null;
        const last = p.endFileId ? await readBytes(p.endFileId) : null;
        if ((p.startFileId && !frame) || (p.endFileId && !last)) throw new ProviderFailure({ kind: 'bad-request', message: t('err.noFrame') });
        // Stored right before it is asked for: from here to the job's id, a reload cannot tell whether it was, so it is
        // told as lost and never asked for again by itself
        await save({ ...video, sent: true, costUsd: quote, costEstimated: !provider.quoteIsPrice || undefined });
        const started = await provider.start(p, model, { first: frame, last }, ctx);
        if (isDone(started)) done = started;
        else await save({ ...video, job: started });
      }
      let failures = 0;
      while (!done) {
        // A provider that answers in one request has no job to ask about
        if (!video.job || !provider.check) throw new ProviderFailure({ kind: 'server', message: t('err.noVideo') });
        try {
          const r = await provider.check(video.job, ctx);
          failures = 0;
          if (isDone(r)) done = r;
          else if (r.progress !== undefined) c.progress(r.progress);
        } catch (e) {
          // A check that fails for a while (offline, the provider's trouble) does not end the job, which keeps running there
          if (!transient(e) || ++failures >= 5) throw e;
        }
        if (!done) await sleep((provider.pollSeconds ?? 10) * 1000, c.signal);
      }
    }
    const file = await storeVideo(conv, task, done?.video, c.signal);
    const costUsd = done?.costUsd ?? video.costUsd;
    const costEstimated = done?.costUsd === undefined ? video.costEstimated : undefined;
    // Under the task's id: told again after a reload, it is the same use
    recordUsage({ id: task.id, conversationId: conv.id, providerId: p.providerId, model: p.model, kind: 'video', costUsd, costEstimated, temporary: conv.temporary });
    return { task: { ...task, video: { ...video, job: undefined, costUsd, costEstimated } }, file };
  } catch (e) {
    if (c.signal.aborted) throw e;
    // A job the provider failed or refused is over; one that could not be checked may still finish (waited for again)
    const suggested = e instanceof MediaApiError ? e.suggestion?.model : undefined;
    return { task: { ...task, video: { ...video, job: transient(e) ? video.job : undefined, ...(suggested ? { suggestedModel: suggested } : {}) } }, error: messageErrorOf(e) };
  }
}

/** Store a task's finished video (with a frame for its thumbnail; none: it is stored already) and return its file part */
async function storeVideo(conv: Conversation, task: TaskRecord, video: Blob | undefined, signal: AbortSignal) {
  const got = video ?? (await readBytes(task.fileId)) ?? new Blob();
  const blob = got.type.startsWith('video/') ? got : new Blob([got], { type: 'video/mp4' });
  const { poster, width, height } = await posterOf(blob);
  signal.throwIfAborted();
  // In the chat's working folder (the top without one, or when it is gone), named by the time it is saved
  const folder = folderPath(conversations.peek().find((c) => c.id === conv.id)?.workDirId);
  const made = { id: task.fileId, conversationId: conv.id, messageId: task.messageId, mime: blob.type, origin: { kind: 'made' as const }, folder };
  const f = video ? await storeBytes(made, blob, !!conv.temporary, poster ?? undefined) : await getFile(task.fileId);
  return { type: 'file' as const, fileId: task.fileId, name: baseName(f?.path ?? ''), mimeType: blob.type, ...(width ? { width, height } : {}), ...(f && folder && isInside(f.path, folder) ? { path: userPath(f.path) } : {}) };
}
