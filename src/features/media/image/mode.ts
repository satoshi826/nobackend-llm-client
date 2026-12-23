// Image mode's model, the open conversation's, and what follows it: its style presets, tag suggestions, negative prompt
// and price, and the model an image is edited on
import { computed, effect, signal } from '@preact/signals';
import { updateConversation } from '../../../state/conversations';
import { currentConv } from '../../../state/screen/open';
import { callContext } from '../models';
import { imageProviderReady, modelRef } from '../state';
import { imageModelChoice, imageModelFor, imageModelOf, imageModels, imageProviderOf, loadPrice } from './models';
import { isPresetNegative, TAG_PRESETS } from './presets';
import type { ImageModelInfo } from './providers/common';
import { imageDefaults, imageSettings, setImageDefaults } from './settings';
import { suggestsTags } from './tags';

/** The model image mode uses, and the tool in the open conversation */
export const currentImageModel = computed(() => imageModelFor(currentConv.value));

/** Tag suggestions show in image mode, by the setting and the current model */
export const tagSuggestionsOn = computed(() => !!currentConv.value.imageMode && suggestsTags(imageSettings.value.value.tagSuggestions, currentImageModel.value?.promptStyle));

/** Choose the model for the current conversation only (image mode); the default clears the choice */
export async function setConversationImageModel(m: ImageModelInfo) {
  await updateConversation({ imageModel: imageModelChoice(m) }, currentConv.peek().id);
  await setImageDefaults({ size: '' });
}

/** Style presets per provider (loaded for the current model's provider) */
const styleLists = signal<Record<string, string[]>>({});
export const imageStyles = computed(() => styleLists.value[currentImageModel.value?.providerId ?? ''] ?? []);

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

// Its price, shown with its options, when its provider lists it apart
effect(() => {
  if (currentImageModel.value) void loadPrice(currentImageModel.value);
});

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
