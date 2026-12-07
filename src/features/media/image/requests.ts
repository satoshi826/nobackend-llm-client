// Image requests: what a request asks for (from image mode's options), and sending, editing, regenerating and
// retrying one, or putting its settings back into image mode.
import * as repo from '../../../lib/db/repo';
import type { Conversation, MessageRecord } from '../../../lib/db/schema';
import type { ImageParams, ImageReference, ImageResult } from '../records';
import { catalogFile, ensureCatalog } from '../../../lib/db/catalog';
import { baseName } from '../../../lib/paths';
import { composerFocus, showToast } from '../../../state/ui';
import { setDraftText } from '../../../state/drafts';
import { currentConv, currentId, messages, persistDraft, saveMessage, updateConversation } from '../../../state/conversations';
import { cancelSuggestions } from '../../../state/suggestions';
import { registerUserRequestHandler } from '../../../state/tool-registry';
import { extrasFor, hasOption, sizeOf, type ImageModelInfo } from './providers/common';
import { qualityTagsAdded, withQualityTags } from './presets';
import { imageDefaults, imageSettings, modelRef, setImageDefaults, withModelExtras } from './settings';
import {
  currentImageModel,
  editModelFor,
  editProviderFor,
  ensureImageKey,
  imageModelChoice,
  imageModelFor,
  imageModelOf,
  imageModels,
  imageProviderReady,
  loadImageModels,
  setImageMode,
  type EditOp
} from './models';
import { addReferences, modeReferences, modeReferencesFor } from './references';
import { randomSeed, runImageJob } from './jobs';
import { t } from './messages';

/** The quality tags for a model's family, when the user keeps them on */
function qualityTagsFor(m: ImageModelInfo | undefined): ImageParams['qualityTags'] {
  return m?.family && imageDefaults.value.qualityTags ? qualityTagsAdded(m.family, imageDefaults.value.qualityTagsByFamily) : undefined;
}

/** Parameters for a new request with a conversation's model and image mode's options (options the model lacks are left out) */
export function paramsFor(conv: Conversation | undefined, prompt: string): ImageParams {
  return paramsWith(imageModelFor(conv), prompt);
}

/**
 * Parameters for a new request with a model, image mode's options (options the model lacks are left out) and the
 * reference images given
 */
function paramsWith(m: ImageModelInfo | undefined, prompt: string, references: ImageReference[] = []): ImageParams {
  const d = imageDefaults.value;
  const seed = d.seed.trim() ? Number(d.seed) : undefined;
  const size = sizeOf(m, d);
  const p: ImageParams = {
    op: 'generate',
    providerId: m?.providerId ?? '',
    model: m?.id ?? '',
    prompt,
    qualityTags: qualityTagsFor(m),
    negativePrompt: hasOption(m, 'negativePrompt') ? d.negativePrompt || undefined : undefined,
    size: size?.id,
    aspectRatio: size ? size.aspect : d.aspectRatio || undefined,
    resolution: size?.tier,
    variants: Math.min(4, Math.max(1, d.variants)),
    style: hasOption(m, 'styles') ? d.style || undefined : undefined,
    seed: hasOption(m, 'seed') && Number.isFinite(seed) ? seed : undefined,
    enhancePrompt: hasOption(m, 'enhance') ? d.enhancePrompt || undefined : undefined,
    safeMode: false,
    format: imageSettings.value.value.imageFormat,
    ...(references.length ? { references } : {})
  };
  const extra = m && extrasFor(m, d.extras[modelRef(m)], p);
  return extra ? { ...p, extra } : p;
}

/** Parameters for a new request from image mode (the current conversation), with its reference images and their strengths */
export function modeParams(prompt: string): ImageParams {
  const m = imageModelFor(currentConv.value);
  const { references } = modeReferencesFor(m);
  const p = paramsWith(m, prompt, references);
  if (!references.length) return p;
  const d = imageDefaults.value;
  return {
    ...p,
    ...(m?.references?.content?.strength ? { strength: d.strength } : {}),
    ...(m?.references?.style?.strength ? { styleStrength: d.styleStrength } : {})
  };
}

/** Send an image prompt from the input box */
export async function sendImagePrompt(prompt: string) {
  if (!prompt.trim() || !ensureImageKey()) return;
  if (!imageModels.value.length) await loadImageModels();
  const p = modeParams(prompt.trim());
  if (!ensureImageKey(p.providerId)) return;
  if (!p.model) {
    showToast(t('err.modelsFailed'), 'error');
    return;
  }
  cancelSuggestions();
  const conv = await persistDraft(prompt);
  // Like attachments, they go with the message they were sent with
  modeReferences.value = [];
  const answer = await addUserRequest(conv, p, prompt.trim());
  // A model that needs an image goes on from the one it made, so the next prompt edits that (unless the user has
  // attached others, changed to a model that needs none, or left the chat meanwhile)
  const made = answer?.status === 'done' ? answer.parts.find((x) => x.type === 'file') : undefined;
  if (made && currentId.peek() === conv.id && !modeReferences.peek().length && currentImageModel.peek()?.references?.content?.required) addReferences([{ fileId: made.fileId, name: made.name }]);
}

/** Add a request and run it; its answer as it ended */
async function addUserRequest(conv: Conversation, p: ImageParams, text: string): Promise<MessageRecord | undefined> {
  const user: MessageRecord = {
    id: repo.newId(),
    conversationId: conv.id,
    parentId: currentConv.value.currentLeafId,
    role: 'user',
    parts: [{ type: 'text', text }],
    createdAt: Date.now(),
    status: 'done',
    imageRequest: p
  };
  await saveMessage(user);
  return runImageJob(conv.id, user.id);
}

/** Upscale an image or remove its background. from: the provider that made it (see editProviderFor) */
export async function imageAction(op: EditOp, sourceFileId: string, opts: { scale?: 2 | 4; from?: { providerId?: string } } = {}) {
  const provider = editProviderFor(op, opts.from);
  if (!provider) return;
  const text = op === 'upscale' ? t('request.upscaleText', { scale: opts.scale ?? 2 }) : t('request.removeBgText');
  // In a new chat (an image whose conversation was deleted) the request starts a saved conversation
  const conv = await persistDraft(text);
  const p: ImageParams = { op, providerId: provider.id, model: '', prompt: '', variants: 1, safeMode: false, format: 'png', sourceFileId, ...(op === 'upscale' ? { scale: opts.scale ?? 2 } : {}) };
  await addUserRequest(conv, p, text);
}

/** An edit by instructions: one image made from the image as its reference, in the model's default size */
export function editParams(m: ImageModelInfo, fileId: string, prompt: string): ImageParams {
  const size = sizeOf(m, {});
  return { ...paramsWith(m, prompt, [{ fileId, role: 'content' }]), size: size?.id, aspectRatio: size?.aspect, resolution: size?.tier, variants: 1 };
}

/** Edit an image by instructions (the viewer), on the model editModelFor picks. from: the provider and model that made it */
export async function editImage(fileId: string, prompt: string, from?: { providerId?: string; model?: string }) {
  const m = editModelFor(from);
  const text = prompt.trim();
  if (!m || !text) return;
  const conv = await persistDraft(text);
  await addUserRequest(conv, editParams(m, fileId, text), text);
}

/** Regenerate an image answer: 'same' reuses the seed (same picture), 'new' picks a new one */
export async function regenerateImage(assistantId: string, seed: 'same' | 'new') {
  const a = messages.value.find((m) => m.id === assistantId);
  if (!a?.parentId || !currentId.value) return;
  await runImageJob(currentId.value, a.parentId, seed === 'same' && a.image?.seed !== undefined ? { seed: a.image.seed } : { seed: randomSeed() });
}

/**
 * Put an image answer's settings back into image mode, without sending: its model (the current one stays, with a
 * note, when it can no longer be used), size, count, style, negative prompt, quality tags, seed (none for an answer
 * that made nothing: a new one each time), strengths and the model's own settings, the reference images still kept,
 * and its prompt in the input box
 */
export async function reuseImageSettings(r: ImageResult) {
  const p = r.params;
  if (p.op !== 'generate') return;
  if (!imageModels.value.length) await loadImageModels();
  const m = imageModelOf(p.providerId, p.model);
  if (m) await updateConversation({ imageModel: imageModelChoice(m) });
  else showToast(t('reuse.noModel', { model: p.model }));
  if (!currentConv.peek().imageMode) await setImageMode(true);
  // Read after the model changed (its family's negative prompt may have been put in)
  const d = imageDefaults.value;
  const family = m?.family;
  await setImageDefaults({
    size: p.size ?? '',
    ...(p.aspectRatio ? { aspectRatio: p.aspectRatio } : {}),
    variants: p.variants,
    ...(hasOption(m, 'styles') ? { style: p.style ?? '' } : {}),
    ...(hasOption(m, 'negativePrompt') ? { negativePrompt: p.negativePrompt ?? '' } : {}),
    ...(hasOption(m, 'seed') ? { seed: r.seed !== undefined ? String(r.seed) : '' } : {}),
    ...(hasOption(m, 'enhance') ? { enhancePrompt: !!p.enhancePrompt } : {}),
    ...(family ? { qualityTags: !!p.qualityTags, qualityTagsByFamily: p.qualityTags ? withQualityTags(d.qualityTagsByFamily, family, p.qualityTags.text) : d.qualityTagsByFamily } : {}),
    ...(p.strength !== undefined ? { strength: p.strength } : {}),
    ...(p.styleStrength !== undefined ? { styleStrength: p.styleStrength } : {}),
    ...(m ? { extras: withModelExtras(d.extras, modelRef(m), p.extra) } : {})
  });
  await ensureCatalog();
  modeReferences.value = (p.references ?? []).flatMap((x) => {
    const f = catalogFile(x.fileId);
    return f ? [{ fileId: f.id, name: baseName(f.path) }] : [];
  });
  setDraftText(currentConv.peek().id, p.prompt);
  composerFocus.value++;
}

/** Retry with what the provider suggested after a content-policy rejection */
export async function retryWithSuggestion(assistantId: string, use: 'prompt' | 'model') {
  const a = messages.value.find((m) => m.id === assistantId);
  const s = a?.image?.suggestion;
  if (!a?.parentId || !currentId.value || !s) return;
  await runImageJob(currentId.value, a.parentId, use === 'prompt' && s.prompt ? { prompt: s.prompt } : s.model ? { model: s.model } : {});
}

// Regenerating / editing an image request runs the image job again (with a new seed). Upscaling and background
// removal take no prompt, so their text is not edited
registerUserRequestHandler({
  id: 'images',
  matches: (m) => !!m.imageRequest,
  run: async (convId, userMsgId) => {
    await runImageJob(convId, userMsgId, { seed: undefined });
  },
  ready: (m) => !!m.imageRequest && imageProviderReady(m.imageRequest.providerId),
  edit: (orig, text) => (orig.imageRequest?.op === 'generate' ? { imageRequest: { ...orig.imageRequest, prompt: text } } : undefined)
});
