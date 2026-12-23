// Image jobs: calling the provider for a request (generate, upscale, background removal) and saving its answer.
import * as repo from '../../../lib/db/repo';
import type { MessageRecord } from '../../../lib/db/schema';
import type { ImageParams, ImageResult } from '../records';
import { readBytes } from '../../../lib/db/files';
import { conversations, saveMessage, updateConversation } from '../../../state/conversations';
import { storeImages } from '../../../state/media';
import { beginRun, endRun } from '../../../state/runs';
import { ProviderFailure } from '../../../lib/providers/errors';
import { extrasFor, hasOption, referenceTrouble, type ImageModelInfo } from './providers/common';
import type { GeneratedImages, ImageProvider, SentReference } from './providers/types';
import { MediaApiError } from '../api';
import { callContext, messageErrorOf } from '../models';
import { providerName } from '../state';
import { fitReference } from './fit';
import { sentPrompt } from './presets';
import { ensureImageKey, imageModelOf, promptTooLong, providerFor } from './models';
import { recordImageUsage } from './cost';
import { t } from './messages';

/** A seed for a request that makes a new picture */
export const randomSeed = () => Math.floor(Math.random() * 999_999_999);

const badRequest = (message: string) => new ProviderFailure({ kind: 'bad-request', message });

/** A request's reference images as its provider takes them, read and fitted to its limit (refused when one is gone) */
export async function sentReferences(provider: ImageProvider, m: ImageModelInfo | undefined, p: ImageParams): Promise<SentReference[]> {
  const refs = p.references ?? [];
  const trouble = m && referenceTrouble(m, refs.length);
  if (trouble) throw badRequest(trouble.message);
  if (!refs.length) return [];
  const limit = provider.referenceLimit;
  if (!limit) throw badRequest(t('ref.none'));
  return Promise.all(
    refs.map(async (r) => {
      const blob = await readBytes(r.fileId);
      if (!blob) throw badRequest(t('err.noReference'));
      // A file that is no picture the browser can draw
      const image = await fitReference(blob, limit, refs.length).catch(() => {
        throw badRequest(t('err.badReference'));
      });
      return { role: r.role, image };
    })
  );
}

/**
 * Make a generation's images (image mode and generate_image): its prompt checked against the model's limit, its
 * reference images read and fitted, its quality tags added
 */
export async function generate(p: ImageParams, signal: AbortSignal): Promise<GeneratedImages> {
  const tooLong = promptTooLong(p);
  if (tooLong) throw badRequest(tooLong.message);
  const provider = providerFor(p.providerId);
  const m = imageModelOf(p.providerId, p.model);
  const refs = await sentReferences(provider, m, p);
  return provider.generate({ ...p, prompt: sentPrompt(p) }, m, callContext(p.providerId, signal), refs);
}

/** Call the provider for one job */
async function call(p: ImageParams, signal: AbortSignal): Promise<{ blobs: Blob[]; result: Partial<ImageResult>; costUsd?: number }> {
  if (p.op === 'generate') {
    const r = await generate(p, signal);
    return { blobs: r.images, result: { seed: p.seed, blurred: r.blurred || undefined, violations: r.violations || undefined, enhancedPrompt: r.enhancedPrompt }, costUsd: r.costUsd };
  }
  const provider = providerFor(p.providerId);
  const ctx = callContext(p.providerId, signal);
  const source = p.sourceFileId ? await readBytes(p.sourceFileId) : null;
  if (!source) throw badRequest(t('err.noSource'));
  const blob = p.op === 'upscale' ? await provider.upscale?.(source, p.scale ?? 2, ctx) : await provider.removeBackground?.(source, ctx);
  if (!blob) throw badRequest(t('err.opUnsupported', { provider: providerName(p.providerId) }));
  return { blobs: [blob], result: {} };
}

/** Run the image job of a request; its answer as it ended (undefined when it could not start) */
export async function runImageJob(convId: string, userMsgId: string, override: Partial<ImageParams> = {}): Promise<MessageRecord | undefined> {
  const conv = conversations.value.find((c) => c.id === convId);
  const user = await repo.getMessage(userMsgId);
  if (!conv || !user?.imageRequest || !ensureImageKey()) return;
  const p: ImageParams = { ...user.imageRequest, ...override };
  if (!ensureImageKey(p.providerId)) return;
  const ctrl = beginRun(conv.id);
  if (!ctrl) return;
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
  let final: MessageRecord = draft;
  try {
    // Kept in memory while it is made (saveMessage), so opening the conversation again shows it as still being made
    await saveMessage(draft);
    await updateConversation({ currentLeafId: draft.id, updatedAt: Date.now() }, conv.id);
    const { blobs, result, costUsd } = await call(p, ctrl.signal);
    if (!blobs.length)
      throw new ProviderFailure(result.violations ? { kind: 'content-policy', message: t('err.policy') } : { kind: 'bad-request', message: t('err.noImage') });
    const parts = await storeImages(conv, draft.id, blobs);
    const cost = recordImageUsage(conv, p, blobs.length, costUsd);
    final = { ...draft, parts, status: 'done', image: { params: p, ...result, costUsd: cost, costEstimated: costUsd === undefined } };
  } catch (e) {
    if (ctrl.signal.aborted) final = { ...draft, status: 'aborted' };
    else {
      final = { ...draft, status: 'error', error: messageErrorOf(e), image: { params: p, ...(e instanceof MediaApiError && e.suggestion ? { suggestion: e.suggestion } : {}) } };
    }
  }
  try {
    await saveMessage(final);
    await updateConversation({ updatedAt: Date.now() }, conv.id);
  } finally {
    // Saved first: a message that waited for the run is answered with the image
    endRun(conv.id, final);
  }
  return final;
}
