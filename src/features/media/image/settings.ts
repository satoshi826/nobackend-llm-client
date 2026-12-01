// Image settings: image mode's last options (where it starts from), the format images are saved in, and the image
// tool's and downloads' switches.
import { computed } from '@preact/signals';
import type { ImageExtras } from '../records';
import { defineFeatureSettings, pickLegacy } from '../../../state/feature-settings';
import type { ImageModelInfo, TagFamily } from './providers/common';
import { qualityTagsText, withQualityTags, type QualityTagsByFamily } from './presets';
import type { TagSuggestions } from './tags';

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

/** "provider|model" (how a model choice is stored on a conversation) */
export const modelRef = (m: { providerId: string; id: string }) => `${m.providerId}|${m.id}`;

export async function setImageDefaults(patch: Partial<ImageDefaults>) {
  await imageSettings.save({ imageDefaults: { ...imageDefaults.value, ...patch } });
}

/** The quality tags a family gets: the user's own, else the recommended ones */
export const qualityTagsOf = (family: TagFamily) => qualityTagsText(family, imageDefaults.value.qualityTagsByFamily);

/** Change a family's quality tags; undefined goes back to the recommended ones */
export async function setQualityTags(family: TagFamily, text: string | undefined) {
  await setImageDefaults({ qualityTagsByFamily: withQualityTags(imageDefaults.value.qualityTagsByFamily, family, text) });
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
export function withModelExtras(all: Record<string, ImageExtras>, ref: string, own: ImageExtras | undefined): Record<string, ImageExtras> {
  const { [ref]: _, ...others } = all;
  return own && Object.keys(own).length ? { ...others, [ref]: own } : others;
}
