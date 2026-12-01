// Image jobs: calling the provider for a request (generate, upscale, background removal) and saving its answer.
import * as repo from '../../../lib/db/repo';
import type { MessageError, MessageRecord } from '../../../lib/db/schema';
import type { ImageParams, ImageResult } from '../records';
import { readBytes } from '../../../lib/db/files';
import { conversations, messages, saveMessage, updateConversation } from '../../../state/conversations';
import { storeImages } from '../../../state/media';
import { beginRun, endRun } from '../../../state/runs';
import { ImageApiError, extrasFor, hasOption, referenceTrouble, type ImageModelInfo } from './providers/common';
import type { ImageProvider, SentReference } from './providers/types';
import { fitReference } from './fit';
import { sentPrompt } from './presets';
import { EDIT_METHOD, callContext, ensureImageKey, imageModelOf, promptTooLong, providerFor } from './models';
import { recordImageUsage } from './cost';
import { t } from './messages';

/** A seed for a request that makes a new picture */
export const randomSeed = () => Math.floor(Math.random() * 999_999_999);

function checkPromptLength(p: ImageParams) {
  const e = promptTooLong(p);
  if (e) throw new ImageApiError({ kind: 'bad-request', message: e.message });
}

/** A request's reference images as its provider takes them, read and fitted to its limit (refused when one is gone) */
export async function sentReferences(provider: ImageProvider, m: ImageModelInfo | undefined, p: ImageParams): Promise<SentReference[]> {
  const refs = p.references ?? [];
  const trouble = m && referenceTrouble(m, refs.length);
  if (trouble) throw new ImageApiError({ kind: 'bad-request', message: trouble.message });
  if (!refs.length) return [];
  if (!provider.referenceLimit) throw new ImageApiError({ kind: 'bad-request', message: t('ref.none') });
  return Promise.all(
    refs.map(async (r) => {
      const blob = await readBytes(r.fileId);
      if (!blob) throw new ImageApiError({ kind: 'bad-request', message: t('err.noReference') });
      // A file that is no picture the browser can draw
      const image = await fitReference(blob, provider.referenceLimit!, refs.length).catch(() => {
        throw new ImageApiError({ kind: 'bad-request', message: t('err.badReference') });
      });
      return { role: r.role, image };
    })
  );
}

/** Call the provider for one job */
async function call(p: ImageParams, signal: AbortSignal): Promise<{ blobs: Blob[]; result: Partial<ImageResult>; costUsd?: number }> {
  const provider = providerFor(p.providerId);
  const ctx = callContext(p.providerId, signal);
  if (p.op === 'generate') {
    checkPromptLength(p);
    const m = imageModelOf(p.providerId, p.model);
    const refs = await sentReferences(provider, m, p);
    const r = await provider.generate({ ...p, prompt: sentPrompt(p) }, m, ctx, refs);
    return { blobs: r.images, result: { seed: p.seed, blurred: r.blurred || undefined, violations: r.violations || undefined, enhancedPrompt: r.enhancedPrompt }, costUsd: r.costUsd };
  }
  const source = p.sourceFileId ? await readBytes(p.sourceFileId) : null;
  if (!source) throw new ImageApiError({ kind: 'bad-request', message: t('err.noSource') });
  if (!provider[EDIT_METHOD[p.op]]) throw new ImageApiError({ kind: 'bad-request', message: t('err.opUnsupported', { provider: provider.label }) });
  const blob = p.op === 'upscale' ? await provider.upscale!(source, p.scale ?? 2, ctx) : await provider.removeBackground!(source, ctx);
  return { blobs: [blob], result: {} };
}

/** Run the image job of a request; its answer as it ended (undefined when it could not start) */
export async function runImageJob(convId: string, userMsgId: string, override: Partial<ImageParams> = {}): Promise<MessageRecord | undefined> {
  const conv = conversations.value.find((c) => c.id === convId);
  const user = messages.value.find((m) => m.id === userMsgId);
  if (!conv || !user?.imageRequest || !ensureImageKey()) return;
  const p: ImageParams = { ...user.imageRequest, ...override };
  if (!ensureImageKey(p.providerId)) return;
  // Only the settings of its own the model takes (a retry may run on another model than the request's)
  const m = imageModelOf(p.providerId, p.model);
  if (p.extra && m) p.extra = extrasFor(m, p.extra, p);
  // Send a seed (when the model takes one) so "same settings again" can reproduce the picture
  if (p.op === 'generate' && p.seed === undefined && hasOption(m, 'seed')) p.seed = randomSeed();
  const draft: MessageRecord = {
    id: repo.newId(),
    conversationId: conv.id,
    parentId: user.id,
    role: 'assistant',
    parts: [],
    createdAt: Date.now(),
    status: 'streaming',
    meta: { providerId: p.providerId, model: p.model || p.op },
    image: { params: p }
  };
  // Kept in memory while it is made (saveMessage), so opening the conversation again shows it as still being made
  await saveMessage(draft);
  await updateConversation({ currentLeafId: draft.id, updatedAt: Date.now() }, conv.id);
  const ctrl = beginRun(conv.id);
  let final: MessageRecord = draft;
  try {
    const { blobs, result, costUsd } = await call(p, ctrl.signal);
    if (!blobs.length)
      throw new ImageApiError(result.violations ? { kind: 'content-policy', message: t('err.policy') } : { kind: 'bad-request', message: t('err.noImage') });
    const parts = await storeImages(conv, draft.id, blobs);
    const cost = recordImageUsage(conv, p, blobs.length, costUsd);
    final = { ...draft, parts, status: 'done', image: { params: p, ...result, costUsd: cost, costEstimated: costUsd === undefined } };
  } catch (e) {
    if (ctrl.signal.aborted) final = { ...draft, status: 'aborted' };
    else {
      const err: MessageError = e instanceof ImageApiError ? e.error : { kind: 'server', message: String((e as Error)?.message ?? e) };
      final = {
        ...draft,
        status: 'error',
        error: { kind: err.kind, message: err.message, hint: err.hint, detail: err.detail, status: err.status },
        image: { params: p, ...(e instanceof ImageApiError && e.suggestion ? { suggestion: e.suggestion } : {}) }
      };
    }
  } finally {
    endRun(conv.id);
  }
  await saveMessage(final);
  await updateConversation({ updatedAt: Date.now() }, conv.id);
  return final;
}
