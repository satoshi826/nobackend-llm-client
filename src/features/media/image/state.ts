// Image generation: image mode's model and options, jobs (generate / upscale / edit / background removal),
// regeneration, and the generate_image tool for chat models.
// Providers are reached only through the ImageProvider interface.
import { computed, effect, signal } from '@preact/signals';
import * as repo from '../../../lib/db/repo';
import type { Conversation, ImageExtras, ImageParams, ImageReference, ImageResult, MessageError, MessageRecord } from '../../../lib/db/schema';
import { readBytes, storeBytes } from '../../../lib/db/files';
import { atPath, catalogFile, ensureCatalog } from '../../../lib/db/catalog';
import { conversationFile } from '../../files';
import { providerConfigOf } from '../../../lib/keys/accounts';
import { plainTransport } from '../../../lib/providers/transport';
import { providerToolError } from '../../../lib/providers/errors';
import { vaultTransport as transport } from '../../../lib/vault/client';
import { authFor } from '../../../state/keys';
import { accountInUse } from '../../../state/models';
import { defineFeatureSettings, pickLegacy } from '../../../state/feature-settings';
import { composerFocus, composerText, openSettings, showToast } from '../../../state/ui';
import { recordUsage } from '../../../state/request-helpers';
import { conversations, currentConv, currentId, messages, persistDraft, saveMessage, updateConversation } from '../../../state/conversations';
import { savedPathOf, storeImages } from '../../../state/media';
import { beginRun, endRun } from '../../../state/runs';
import { cancelSuggestions } from '../../../state/suggestions';
import { registerToolProvider, registerUserRequestHandler } from '../../../state/tool-registry';
import { veniceImageProvider } from './providers/venice';
import { openrouterImageProvider } from './providers/openrouter';
import { geminiImageProvider } from './providers/gemini';
import { openaiImageProvider } from './providers/openai';
import { ImageApiError, extrasFor, generationCost, hasOption, promptLength, referenceMax, referenceRole, referenceTrouble, sizeOf, type ImageModelInfo, type TagFamily } from './providers/common';
import { fitReference } from './fit';
import { deepinfraImageProvider, nanogptImageProvider, togetherImageProvider } from './providers/hosts';
import { imageProviderList, imageProviderOf, registerImageProvider, type ImageCallContext, type ImageProvider, type SentReference } from './providers/types';
import { imageStems, makeImageTool, type ImageToolInput } from './tool';
import { baseName, cleanFileName, extOfMime, isInside } from '../../../lib/paths';
import { isSkillPath, resolveModelPath, userPath } from '../../../lib/model-path';
import { TAG_PRESETS, isPresetNegative, qualityTagsAdded, qualityTagsText, sentPrompt, withQualityTags, type QualityTagsByFamily } from './presets';
import { formatNumber, TranslatedError } from '../../../lib/i18n';
import { modelLists } from '../models';
import { suggestsTags, type TagSuggestions } from './tags';
import { t } from './messages';

// Image providers in menu order. A provider is offered once its key is set.
registerImageProvider(veniceImageProvider);
registerImageProvider(openrouterImageProvider);
registerImageProvider(geminiImageProvider);
registerImageProvider(openaiImageProvider);
registerImageProvider(nanogptImageProvider);
registerImageProvider(deepinfraImageProvider);
registerImageProvider(togetherImageProvider);

export interface ImageDefaults {
  /** The default image model (Settings → 画像): used by the generate_image tool and image mode */
  providerId: string;
  model: string;
  /** The chosen size (ImageSize.id) of the model */
  size: string;
  /** The chosen aspect ratio, kept when the model changes (its size ids differ) */
  aspectRatio: string;
  variants: number;
  style: string;
  negativePrompt: string;
  enhancePrompt: boolean;
  seed: string;
  /** Add quality tags for the model's family */
  qualityTags: boolean;
  /** The quality tags of each family the user changed; a family left out gets the recommended ones (presets.ts) */
  qualityTagsByFamily: QualityTagsByFamily;
  /** How far a result may move from its content references, and how strongly style references apply (models that take them) */
  strength: number;
  styleStrength: number;
  /** The settings of its own changed for each model (by modelRef), only those that differ from its default */
  extras: Record<string, ImageExtras>;
}
const DEFAULT_IMAGE_SETTINGS = {
  /** Format images are saved in */
  imageFormat: 'webp' as 'webp' | 'png' | 'jpeg',
  /** Last-used options (image mode starts from these) */
  imageDefaults: { providerId: '', model: '', size: '', aspectRatio: '1:1', variants: 1, style: '', negativePrompt: '', enhancePrompt: false, seed: '', qualityTags: true, qualityTagsByFamily: {}, strength: 0.6, styleStrength: 0.5, extras: {} } as ImageDefaults,
  /** Write how an image made here was made (prompt, settings) into the copy the user downloads */
  downloadParameters: true,
  /** Let chat models create images with the generate_image tool */
  imageTool: true,
  /** Tag suggestions while an image prompt is typed */
  tagSuggestions: 'auto' as TagSuggestions
};
// Sealed: image mode's last options hold the user's own text (the negative prompt)
export const imageSettings = defineFeatureSettings('images', DEFAULT_IMAGE_SETTINGS, {
  sealed: true,
  legacy: (old) => {
    const p = pickLegacy(old, DEFAULT_IMAGE_SETTINGS);
    return p.imageDefaults ? { ...p, imageDefaults: { ...DEFAULT_IMAGE_SETTINGS.imageDefaults, ...p.imageDefaults } } : p;
  }
});

/** Image mode's options, with the defaults of options added after they were saved */
export const imageDefaults = computed((): ImageDefaults => ({ ...DEFAULT_IMAGE_SETTINGS.imageDefaults, ...imageSettings.value.value.imageDefaults }));

/** Changes to an existing image the provider makes by itself, and the provider method that runs each */
export type EditOp = 'upscale' | 'remove-bg';
const EDIT_METHOD = { upscale: 'upscale', 'remove-bg': 'removeBackground' } as const;

function providerFor(id: string): ImageProvider {
  const p = imageProviderOf(id);
  if (!p) throw new ImageApiError({ kind: 'bad-request', message: t('err.unsupportedProvider', { id }) });
  return p;
}

function callContext(providerId: string, signal?: AbortSignal): ImageCallContext {
  const p = providerFor(providerId);
  return { config: providerConfigOf(p.account)!, auth: authFor(p.account), transport, signal };
}

/** Style presets per provider (loaded for the current model's provider) */
const styleLists = signal<Record<string, string[]>>({});
export const imageStyles = computed(() => styleLists.value[currentImageModel.value?.providerId ?? ''] ?? []);

/** Image providers in use (key set, connection on): only their models are offered */
export const readyImageProviders = computed(() => imageProviderList().filter((p) => accountInUse(p.account)));
/** Image generation needs the key of at least one image provider */
export const imageReady = computed(() => readyImageProviders.value.length > 0);
/** Image models of every provider in use */
const lists = modelLists({
  providers: readyImageProviders,
  /** v5: models list the settings of their own they take */
  cacheKey: (id) => `cache:imageModels:v5:${id}`,
  fetch: (p) => p.listModels(providerConfigOf(p.account)!, p.keyedList ? transport : plainTransport, p.keyedList ? authFor(p.account) : undefined)
});
export const imageModels = lists.models;
export const imageModelsError = lists.error;
export const loadImageModels = lists.load;
export const loadedImageModels = lists.loaded;

/**
 * Where an upscale or a background removal runs: the provider that made the image (from) when it offers it, else the
 * first ready one that does
 */
export function editProviderFor(op: EditOp, from: { providerId?: string } = {}): ImageProvider | undefined {
  const able = readyImageProviders.value.filter((p) => !!p[EDIT_METHOD[op]]);
  return able.find((p) => p.id === from.providerId) ?? able[0];
}

/**
 * The model an edit by instructions runs on (a generation from the image as its one reference): the model that made
 * it when it takes an image, else the current image model when it does, else the first that does, of the provider
 * that made it first
 */
export function editModelFor(from: { providerId?: string; model?: string } = {}): ImageModelInfo | undefined {
  const takes = (m: ImageModelInfo | undefined) => (m?.references?.content && imageProviderReady(m.providerId) ? m : undefined);
  const able = imageModels.value.filter((m) => takes(m));
  return takes(imageModelOf(from.providerId, from.model)) ?? takes(currentImageModel.value) ?? able.find((m) => m.providerId === from.providerId) ?? able[0];
}

/** Style presets of the current model's provider (once per provider) */
export async function loadImageStyles() {
  const p = imageProviderOf(currentImageModel.value?.providerId ?? '');
  if (!p?.listStyles || p.id in styleLists.value || !accountInUse(p.account)) return;
  try {
    const list = await p.listStyles(callContext(p.id));
    styleLists.value = { ...styleLists.value, [p.id]: list };
  } catch {
    /* styles are optional */
  }
}

export function imageModelOf(providerId: string | undefined, id: string | undefined): ImageModelInfo | undefined {
  return imageModels.value.find((m) => m.id === id && (!providerId || m.providerId === providerId));
}

/** Models that make images from text (those that need an image are left out of the menus) */
export const generationModels = computed(() => imageModels.value.filter((m) => !m.references?.content?.required));

/** "provider|model" (how a model choice is stored on a conversation) */
export const modelRef = (m: { providerId: string; id: string }) => `${m.providerId}|${m.id}`;
function byRef(ref: string | undefined): ImageModelInfo | undefined {
  const i = ref?.indexOf('|') ?? -1;
  return ref && i > 0 ? imageModelOf(ref.slice(0, i), ref.slice(i + 1)) : undefined;
}

/** The default model: the one chosen in settings, else one its provider marks as default (Venice does), else the first one */
export const defaultImageModel = computed(() => {
  const list = generationModels.value;
  const d = imageDefaults.value;
  return imageModelOf(d.providerId || undefined, d.model || undefined) ?? list.find((m) => m.traits.includes('default')) ?? list[0];
});

/** The model for a conversation: its own choice in image mode, else the default */
export function imageModelFor(conv: Conversation | undefined): ImageModelInfo | undefined {
  return byRef(conv?.imageModel) ?? defaultImageModel.value;
}

/** The model image mode (and the tool, in the current conversation) uses */
export const currentImageModel = computed(() => imageModelFor(currentConv.value));

/** Tag suggestions show in image mode, by the setting and the current model */
export const tagSuggestionsOn = computed(() => !!currentConv.value.imageMode && suggestsTags(imageSettings.value.value.tagSuggestions, currentImageModel.value?.promptStyle));

export async function setImageDefaults(patch: Partial<ImageDefaults>) {
  await imageSettings.save({ imageDefaults: { ...imageDefaults.value, ...patch } });
}

/** A conversation's choice of image model: none for the default */
const imageModelChoice = (m: ImageModelInfo) => (defaultImageModel.value && modelRef(defaultImageModel.value) === modelRef(m) ? undefined : modelRef(m));

/** Choose the model for the current conversation only (image mode); the default clears the choice */
export async function setConversationImageModel(m: ImageModelInfo) {
  await updateConversation({ imageModel: imageModelChoice(m) });
  await setImageDefaults({ size: '' });
}

/** Choose the default model (settings) */
export async function setDefaultImageModel(m: ImageModelInfo) {
  await setImageDefaults({ providerId: m.providerId, model: m.id, size: '' });
}

// Image mode's negative prompt follows the model's family while the user has none of their own (it is empty or a preset)
let negativeFor: string | undefined;
effect(() => {
  const m = currentImageModel.value;
  if (!m || modelRef(m) === negativeFor) return;
  negativeFor = modelRef(m);
  const now = imageDefaults.peek().negativePrompt;
  const preset = m.family ? TAG_PRESETS[m.family].negative : '';
  if (now !== preset && (!now || isPresetNegative(now))) void setImageDefaults({ negativePrompt: preset });
});

/** The quality tags a family gets: the user's own, else the recommended ones */
export const qualityTagsOf = (family: TagFamily) => qualityTagsText(family, imageDefaults.value.qualityTagsByFamily);

/** Change a family's quality tags; undefined goes back to the recommended ones */
export async function setQualityTags(family: TagFamily, text: string | undefined) {
  await setImageDefaults({ qualityTagsByFamily: withQualityTags(imageDefaults.value.qualityTagsByFamily, family, text) });
}

/** The quality tags for a model's family, when the user keeps them on */
function qualityTagsFor(m: ImageModelInfo | undefined): ImageParams['qualityTags'] {
  return m?.family && imageDefaults.value.qualityTags ? qualityTagsAdded(m.family, imageDefaults.value.qualityTagsByFamily) : undefined;
}

// Prices some providers list per model (OpenRouter) are fetched when the model is in use
const pricingAsked = new Set<string>();
effect(() => {
  for (const m of [currentImageModel.value, defaultImageModel.value]) {
    if (!m || pricingAsked.has(modelRef(m))) continue;
    const p = imageProviderOf(m.providerId);
    if (!p?.loadPricing || m.pricing.generation !== undefined || m.constraints.sizes.some((s) => s.price !== undefined)) continue;
    pricingAsked.add(modelRef(m));
    void p
      .loadPricing(m, providerConfigOf(p.account)!, plainTransport)
      .then((priced) => {
        if (priced !== m) lists.set(imageModels.peek().map((x) => (modelRef(x) === modelRef(m) ? priced : x)));
      })
      .catch(() => {});
  }
});

const randomSeed = () => Math.floor(Math.random() * 999_999_999);

/** Whether an image provider can be used now (its key is set and unlocked) */
export const imageProviderReady = (providerId: string) => accountInUse(imageProviderOf(providerId)?.account ?? providerId);

function ensureImageKey(providerId?: string): boolean {
  if (providerId ? imageProviderReady(providerId) : imageReady.value) return true;
  openSettings('connections');
  showToast(t('bar.needKey'), 'error');
  return false;
}

/** Turn image mode on/off for the current conversation (or the new chat) */
export async function setImageMode(on: boolean) {
  // It takes the input box over from video mode
  await updateConversation(on ? { imageMode: true, videoMode: false } : { imageMode: false });
  if (on) {
    void loadImageModels();
    void loadImageStyles();
  }
}

/** A reference image attached in image mode: its file, and its name for the tooltip */
export interface ModeReference {
  fileId: string;
  name?: string;
}

/** Image mode's reference images, in the order attached (the numbers a prompt names them by); at most 16 */
export const modeReferences = signal<ModeReference[]>([]);
// They belong to the conversation they were attached in
effect(() => {
  void currentId.value;
  modeReferences.value = [];
});

const MAX_REFERENCES = 16;

/** Add reference images to image mode (those already attached are left as they are) */
export function addReferences(items: ModeReference[]) {
  const now = modeReferences.peek();
  const added = items.filter((x, i) => !now.some((r) => r.fileId === x.fileId) && items.findIndex((y) => y.fileId === x.fileId) === i);
  modeReferences.value = [...now, ...added].slice(0, MAX_REFERENCES);
}

/** Reference images from the user's device: kept in the Files tab like any image brought in (with a temporary chat's, in memory) */
export async function addReferenceFiles(files: File[]) {
  const temporary = !!currentConv.peek().temporary;
  const stored = await Promise.all(
    files.map(async (file) => {
      const id = repo.newId();
      await storeBytes({ id, mime: file.type, origin: { kind: 'upload' }, name: file.name }, file, temporary);
      return { fileId: id, name: file.name };
    })
  );
  addReferences(stored);
}

export function removeReferences(ids: string[]) {
  modeReferences.value = modeReferences.peek().filter((r) => !ids.includes(r.fileId));
}

/** Image mode with an image as its reference (the viewer, the Files tab) */
export async function addAsReference(fileId: string, name?: string) {
  addReferences([{ fileId, name }]);
  if (!currentConv.peek().imageMode) await setImageMode(true);
}

/** The reference images image mode sends to a model, with the role the model takes them in; those it cannot take: why */
export function modeReferencesFor(m: ImageModelInfo | undefined): { references: ImageReference[]; trouble?: TranslatedError } {
  const refs = modeReferences.value;
  const role = referenceRole(m) ?? 'content';
  return { references: refs.map((r) => ({ fileId: r.fileId, role })), trouble: referenceTrouble(m, refs.length) };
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

/** Choose a value of a model's own setting for image mode; its default (or undefined) takes the change away */
export async function setExtra<K extends keyof ImageExtras>(m: ImageModelInfo, key: K, value: ImageExtras[K] | undefined) {
  const all = imageDefaults.value.extras;
  const ref = modelRef(m);
  const own: ImageExtras = { ...all[ref] };
  if (value === undefined || value === m.extras?.find((s) => s.key === key)?.default) delete own[key];
  else own[key] = value;
  await setImageDefaults({ extras: withModelExtras(all, ref, own) });
}

/** Every model's changed settings with one model's replaced (none: taken away) */
function withModelExtras(all: Record<string, ImageExtras>, ref: string, own: ImageExtras | undefined): Record<string, ImageExtras> {
  const { [ref]: _, ...others } = all;
  return own && Object.keys(own).length ? { ...others, [ref]: own } : others;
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
  composerText.value = p.prompt;
  composerFocus.value++;
}

/** Retry with what the provider suggested after a content-policy rejection */
export async function retryWithSuggestion(assistantId: string, use: 'prompt' | 'model') {
  const a = messages.value.find((m) => m.id === assistantId);
  const s = a?.image?.suggestion;
  if (!a?.parentId || !currentId.value || !s) return;
  await runImageJob(currentId.value, a.parentId, use === 'prompt' && s.prompt ? { prompt: s.prompt } : s.model ? { model: s.model } : {});
}

/** A prompt's length and its model's limit, when the model has one */
export function promptUse(p: ImageParams): { n: number; limit: number } | undefined {
  const limit = p.op === 'generate' ? imageModelOf(p.providerId, p.model)?.promptLimit : undefined;
  return limit === undefined ? undefined : { n: promptLength(sentPrompt(p)), limit };
}

/** Characters the prompt itself may take: its model's limit less the quality tags added to it (undefined: no limit) */
export function promptRoom(p: ImageParams): number | undefined {
  const limit = promptUse(p)?.limit;
  return limit === undefined ? undefined : limit - promptLength(sentPrompt({ ...p, prompt: '' }));
}

/** Refuse a prompt longer than its model takes, before it is sent */
/** Why the prompt cannot be sent (longer than the model takes), else undefined */
function promptTooLong(p: ImageParams): TranslatedError | undefined {
  const use = promptUse(p);
  return use && use.n > use.limit ? new TranslatedError(() => t('err.tooLong', { n: formatNumber(use.n), limit: formatNumber(use.limit) })) : undefined;
}

function checkPromptLength(p: ImageParams) {
  const e = promptTooLong(p);
  if (e) throw new ImageApiError({ kind: 'bad-request', message: e.message });
}

/** A request's reference images as its provider takes them, read and fitted to its limit (refused when one is gone) */
async function sentReferences(provider: ImageProvider, m: ImageModelInfo | undefined, p: ImageParams): Promise<SentReference[]> {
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

/** What a request costs (estimate; undefined when unknown) */
export function estimateCost(p: ImageParams): number | undefined {
  return p.op === 'generate' ? generationCost(p, imageModelOf(p.providerId, p.model)) : imageProviderOf(p.providerId)?.editCost?.(p);
}

/** Who sees the prompt for a model (input box, tool approval card) */
export function privacyLabelOf(m: ImageModelInfo | undefined) {
  return (m && imageProviderOf(m.providerId)?.privacyLabel(m)) ?? { tone: 'zinc' as const, label: '', title: '' };
}

/** Record an image job: the cost the provider reported, else the estimate (also counted in the conversation's total) */
function recordImageUsage(conv: Conversation, p: ImageParams, count: number, reported?: number): number | undefined {
  const est = reported ?? estimateCost({ ...p, variants: count });
  recordUsage({ id: repo.newId(), conversationId: conv.id, providerId: p.providerId, model: p.model || p.op, kind: 'image', costUsd: est, costEstimated: reported === undefined, temporary: conv.temporary });
  return est;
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

// ---- generate_image tool (chat models) ----
/** The request the generate_image tool makes for an input (shown in full on its card before and after running) */
export function toolParams(conv: Conversation | undefined, input: Partial<ImageToolInput>): ImageParams {
  const base = paramsFor(conv, input.prompt ?? '');
  const m = imageModelFor(conv);
  // The aspect the chat model asked for, in image mode's tier (when the image model has that aspect)
  const asked = input.aspect_ratio ? sizeOf(m, { aspectRatio: input.aspect_ratio, resolution: base.resolution }) : undefined;
  const sized = asked && asked.aspect === input.aspect_ratio ? { size: asked.id, aspectRatio: asked.aspect, resolution: asked.tier } : {};
  // Without a negative prompt of the chat model's own, a tag family's recommended one
  const negative = input.negative_prompt || (m?.family ? TAG_PRESETS[m.family].negative : '') || undefined;
  return { ...base, ...sized, variants: 1, negativePrompt: hasOption(m, 'negativePrompt') ? negative : undefined, seed: hasOption(m, 'seed') ? randomSeed() : undefined, enhancePrompt: false };
}

/** The chat as it is now: a file written earlier in this answer may have made its working folder */
const convNow = (conv: Conversation) => conversations.value.find((c) => c.id === conv.id) ?? conv;

/**
 * The path in the working folder `dir` that a model's path names (as file tools take paths), undefined before the
 * chat has one. Refused as file tools refuse it, and when it names a skill's file, which generate_image neither sends
 * nor writes (skill: why, and what to do instead)
 */
function inWorkDir(raw: string, dir: string, use: 'read' | 'write', skill: () => string): string | undefined {
  if (isSkillPath(raw)) throw new TranslatedError(skill);
  return dir ? resolveModelPath(raw, { workDir: dir, skills: [] }, use).inner : undefined;
}

/**
 * Where in the working folder `dir` generate_image saves at the path a model gave ('assets/hero.png', cleaned as
 * write_file cleans names): undefined before the chat has one, the path then ignored. Refused as inWorkDir refuses it
 */
export function imageSavePath(raw: string, dir: string): string | undefined {
  const path = inWorkDir(raw, dir, 'write', () => t('err.toolPathSkill', { path: raw }));
  return path && cleanFileName(path, 'png');
}

/**
 * The images a chat model named as references (file ids, or paths as file tools take them), by file id: those it
 * may read in this conversation (in its working folder, or attached), and images made in it that lie in no other
 * chat's working folder. Refused (by the name given) when one is none of these, or no image
 */
export async function toolReferenceIds(conv: Conversation, history: MessageRecord[], refs: string[]): Promise<string[]> {
  await ensureCatalog();
  const dir = convNow(conv).workDir ?? '';
  return Promise.all(
    refs.map(async (ref) => {
      const byId = catalogFile(ref);
      const path = byId ? undefined : inWorkDir(ref, dir, 'read', () => t('err.toolReferenceSkill', { ref }));
      const f = byId ?? (path ? atPath(dir + path) : undefined);
      const madeHere = f?.conversationId === conv.id && !conversations.value.some((c) => c.id !== conv.id && c.workDir && isInside(f.path, c.workDir));
      if (f?.kind === 'image' && (madeHere || (await conversationFile(conv, history, f.id)))) return f.id;
      throw new TranslatedError(() => t('err.toolReference', { ref }));
    })
  );
}

async function runImageTool(conv: Conversation, history: MessageRecord[], messageId: string, input: ImageToolInput, signal: AbortSignal) {
  const now = convNow(conv);
  const dir = now.workDir ?? '';
  // Refused before anything is sent
  const asked = input.path ? imageSavePath(input.path, dir) : undefined;
  if (!imageModels.value.length) await loadImageModels();
  const model = imageModelFor(conv);
  const ids = await toolReferenceIds(conv, history, input.reference_images ?? []);
  const role = referenceRole(model) ?? 'content';
  const p: ImageParams = { ...toolParams(conv, input), ...(ids.length ? { references: ids.map((fileId) => ({ fileId, role })) } : {}) };
  // The app's own errors and the provider's are read by the chat model in English (TranslatedError)
  if (!p.model) throw new TranslatedError(() => t('err.modelsFailed'));
  const tooLong = promptTooLong(p);
  if (tooLong) throw tooLong;
  const provider = providerFor(p.providerId);
  const r = await sentReferences(provider, model, p)
    .then((refs) => provider.generate({ ...p, prompt: sentPrompt(p) }, model, callContext(p.providerId, signal), refs))
    .catch((e: unknown) => {
      throw e instanceof ImageApiError ? providerToolError(e.error) : e;
    });
  if (!r.images.length) throw new TranslatedError(() => (r.violations ? t('err.policy') : t('err.noImage')));
  const stems = asked ? imageStems(asked, r.images.length) : undefined;
  const parts = await storeImages(now, messageId, r.images, stems?.map((s, i) => `${s}.${extOfMime(r.images[i].type || 'image/png')}`));
  const cost = recordImageUsage(now, p, r.images.length, r.costUsd);
  return {
    fileIds: parts.map((x) => x.fileId),
    sizes: Object.fromEntries(parts.flatMap((x) => (x.width && x.height ? [[x.fileId, { width: x.width, height: x.height }]] : []))),
    paths: parts.map((x) => {
      const path = savedPathOf(x.fileId) ?? x.name;
      return dir ? userPath(path) : path;
    }),
    ...(asked ? { asked: userPath(dir + asked) } : {}),
    inWorkDir: !!dir,
    model: model?.name ?? p.model,
    blurred: !!r.blurred,
    request: {
      provider: provider.label,
      prompt: sentPrompt(p),
      negativePrompt: p.negativePrompt,
      aspectRatio: p.aspectRatio,
      resolution: p.resolution,
      size: p.size,
      references: p.references,
      extra: p.extra,
      costUsd: cost,
      costEstimated: r.costUsd === undefined
    }
  };
}

// Chat models can create images when the user turned it on (needs the image provider's key)
registerToolProvider({
  id: 'images',
  label: () => t('settings.title'),
  tools: ({ conv, messageId, history }) => {
    if (!imageSettings.value.value.imageTool || !imageReady.value) return [];
    // Load the model list now, so the approval card can name the model and its price
    if (!imageModels.value.length) void loadImageModels();
    const m = imageModelFor(conv);
    const p = toolParams(conv, {});
    const role = referenceRole(m);
    return [
      makeImageTool(
        (input, signal) => runImageTool(conv, history, messageId, input, signal),
        m && { promptStyle: m.promptStyle, promptLimit: promptRoom(p), qualityTags: p.qualityTags?.text, ...(role ? { references: { max: referenceMax(m), role } } : {}) }
      )
    ];
  }
});

