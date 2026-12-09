// Image providers and models: which are ready, the model a conversation uses and the default one, style presets,
// where edits run, image mode itself, and each model's prompt limit. Providers are reached only through the
// ImageProvider interface.
import { computed, effect, signal } from '@preact/signals';
import type { Conversation } from '../../../lib/db/schema';
import type { ImageParams } from '../records';
import { providerConfigOf } from '../../../lib/keys/accounts';
import { plainTransport } from '../../../lib/providers/transport';
import { vaultTransport as transport } from '../../../lib/vault/client';
import { formatNumber, TranslatedError } from '../../../lib/i18n';
import { authFor } from '../../../state/keys';
import { accountInUse } from '../../../state/models';
import { connectionSettingsOf } from '../../../state/request-helpers';
import { openSettings, showToast } from '../../../state/ui';
import { currentConv, updateConversation } from '../../../state/conversations';
import { veniceImageProvider } from './providers/venice';
import { openrouterImageProvider } from './providers/openrouter';
import { geminiImageProvider } from './providers/gemini';
import { openaiImageProvider } from './providers/openai';
import { deepinfraImageProvider, nanogptImageProvider, togetherImageProvider } from './providers/hosts';
import { ImageApiError, promptLength, type ImageModelInfo } from './providers/common';
import { imageProviderList, imageProviderOf, registerImageProvider, type ImageCallContext, type ImageProvider } from './providers/types';
import { TAG_PRESETS, isPresetNegative, sentPrompt } from './presets';
import { modelLists } from '../models';
import { suggestsTags } from './tags';
import { imageDefaults, imageSettings, modelRef, setImageDefaults } from './settings';
import { t } from './messages';

// Image providers in menu order. A provider is offered once its key is set.
registerImageProvider(veniceImageProvider);
registerImageProvider(openrouterImageProvider);
registerImageProvider(geminiImageProvider);
registerImageProvider(openaiImageProvider);
registerImageProvider(nanogptImageProvider);
registerImageProvider(deepinfraImageProvider);
registerImageProvider(togetherImageProvider);

/** Changes to an existing image the provider makes by itself, and the provider method that runs each */
export type EditOp = 'upscale' | 'remove-bg';
export const EDIT_METHOD = { upscale: 'upscale', 'remove-bg': 'removeBackground' } as const;

/** The image provider of an id (refused when it is not one) */
export function providerFor(id: string): ImageProvider {
  const p = imageProviderOf(id);
  if (!p) throw new ImageApiError({ kind: 'bad-request', message: t('err.unsupportedProvider', { id }) });
  return p;
}

/** What a call to an image provider takes: its connection, its key (through the vault) and its abort signal */
export function callContext(providerId: string, signal?: AbortSignal): ImageCallContext {
  const p = providerFor(providerId);
  return { config: providerConfigOf(p.account)!, settings: connectionSettingsOf(p.account), auth: authFor(p.account), transport, signal };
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
      .loadPricing(m, providerConfigOf(p.account)!, plainTransport)
      .then((priced) => {
        if (priced !== m) lists.set(imageModels.peek().map((x) => (modelRef(x) === modelRef(m) ? priced : x)));
      })
      .catch(() => {});
  }
});

/** Whether an image provider can be used now (its key is set and unlocked) */
export const imageProviderReady = (providerId: string) => accountInUse(imageProviderOf(providerId)?.account ?? providerId);

export function ensureImageKey(providerId?: string): boolean {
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

/** Who sees the prompt for a model (input box, tool approval card) */
export function privacyLabelOf(m: ImageModelInfo | undefined) {
  return (m && imageProviderOf(m.providerId)?.privacyLabel(m)) ?? { tone: 'zinc' as const, label: '', title: '' };
}
