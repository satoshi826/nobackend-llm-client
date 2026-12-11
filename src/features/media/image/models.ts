// Image providers and models: the models of the providers in use, the model a conversation uses and the default one,
// style presets, where edits run, and each model's prompt limit. Providers are reached only through the ImageProvider
// interface.
import { computed, effect, signal } from '@preact/signals';
import type { Conversation } from '../../../lib/db/schema';
import type { ImageParams } from '../records';
import { formatNumber, TranslatedError } from '../../../lib/i18n';
import { currentConv, updateConversation } from '../../../state/conversations';
import { imageModelInfoOf, promptLength, type ImageModelInfo } from './providers/common';
import type { ImageProvider } from './providers/types';
import { TAG_PRESETS, isPresetNegative, sentPrompt } from './presets';
import { callContext, listContext, mediaModels, PROVIDERS } from '../models';
import { imageProviderReady, modelRef, readyImageProviders } from '../state';
import { suggestsTags } from './tags';
import { imageDefaults, imageSettings, setImageDefaults } from './settings';
import { t } from './messages';

/** Changes to an existing image the provider makes by itself, and the provider method that runs each */
export type EditOp = 'upscale' | 'remove-bg';
export const EDIT_METHOD = { upscale: 'upscale', 'remove-bg': 'removeBackground' } as const;

const images = mediaModels<ImageModelInfo, ImageProvider>({
  providers: PROVIDERS.image,
  ready: readyImageProviders,
  /** v6: the options a model takes are listed (none when left out) */
  cacheKey: (id) => `cache:imageModels:v6:${id}`,
  parseModel: imageModelInfoOf,
  text: { unsupported: (id) => t('err.unsupportedProvider', { id }), needKey: () => t('bar.needKey') }
});
export const {
  providerOf: imageProviderOf,
  providerFor,
  models: imageModels,
  error: imageModelsError,
  load: loadImageModels,
  loaded: loadedImageModels,
  modelOf: imageModelOf,
  privacyLabelOf,
  ensureKey: ensureImageKey
} = images;

/** Style presets per provider (loaded for the current model's provider) */
const styleLists = signal<Record<string, string[]>>({});
export const imageStyles = computed(() => styleLists.value[currentImageModel.value?.providerId ?? ''] ?? []);

/**
 * Where an upscale or a background removal runs: the provider that made the image (from) when it offers it, else the
 * first ready one that does
 */
export function editProviderFor(op: EditOp, from: { providerId?: string } = {}): string | undefined {
  const able = readyImageProviders.value.filter((id) => !!PROVIDERS.image[id][EDIT_METHOD[op]]);
  return able.find((id) => id === from.providerId) ?? able[0];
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
  const id = currentImageModel.value?.providerId ?? '';
  const p = imageProviderOf(id);
  if (!p?.listStyles || id in styleLists.value || !imageProviderReady(id)) return;
  try {
    const list = await p.listStyles(callContext(id));
    styleLists.value = { ...styleLists.value, [id]: list };
  } catch {
    /* styles are optional */
  }
}

/** Models that make images from text (those that need an image are left out of the menus) */
export const generationModels = computed(() => imageModels.value.filter((m) => !m.references?.content?.required));

/** The default model: the one chosen in settings, else one its provider marks as default (Venice does), else the first one */
export const defaultImageModel = computed(() => {
  const list = generationModels.value;
  const d = imageDefaults.value;
  return imageModelOf(d.providerId || undefined, d.model || undefined) ?? list.find((m) => m.traits.includes('default')) ?? list[0];
});

/** The model for a conversation: its own choice in image mode, else the default */
export function imageModelFor(conv: Conversation | undefined): ImageModelInfo | undefined {
  return images.byRef(conv?.imageModel) ?? defaultImageModel.value;
}

/** The model image mode (and the tool, in the current conversation) uses */
export const currentImageModel = computed(() => imageModelFor(currentConv.value));

/** Tag suggestions show in image mode, by the setting and the current model */
export const tagSuggestionsOn = computed(() => !!currentConv.value.imageMode && suggestsTags(imageSettings.value.value.tagSuggestions, currentImageModel.value?.promptStyle));

/** A conversation's choice of image model: none for the default */
export const imageModelChoice = (m: ImageModelInfo) => (defaultImageModel.value && modelRef(defaultImageModel.value) === modelRef(m) ? undefined : modelRef(m));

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

// Prices some providers list per model (OpenRouter) are fetched when the model is in use
const pricingAsked = new Set<string>();
effect(() => {
  for (const m of [currentImageModel.value, defaultImageModel.value]) {
    if (!m || pricingAsked.has(modelRef(m))) continue;
    const p = imageProviderOf(m.providerId);
    if (!p?.loadPricing || m.pricing.generation !== undefined || m.constraints.sizes.some((s) => s.price !== undefined)) continue;
    pricingAsked.add(modelRef(m));
    void p
      .loadPricing(m, listContext(m.providerId))
      .then((priced) => {
        if (priced !== m) images.set(imageModels.peek().map((x) => (modelRef(x) === modelRef(m) ? priced : x)));
      })
      .catch(() => {});
  }
});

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

/** Why the prompt cannot be sent (longer than the model takes), else undefined */
export function promptTooLong(p: ImageParams): TranslatedError | undefined {
  const use = promptUse(p);
  return use && use.n > use.limit ? new TranslatedError(() => t('err.tooLong', { n: formatNumber(use.n), limit: formatNumber(use.limit) })) : undefined;
}
