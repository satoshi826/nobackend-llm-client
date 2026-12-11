// Image settings: image mode's last options (where it starts from), the format images are saved in, and the image
// tool's and downloads' switches.
import { computed } from '@preact/signals';
import { IMAGE_FORMATS, parseImageExtras, type ImageExtras, type ImageFormat } from '../records';
import { defineFeatureSettings } from '../../../state/feature-settings';
import { modelRef } from '../state';
import type { ImageModelInfo } from './providers/common';
import { qualityTagsByFamilyOf, type QualityTagsByFamily } from './presets';
import { TAG_SUGGESTIONS, type TagSuggestions } from './tags';
import { booleanOf, fieldsOf, finiteOf, isOneOf, recordOf, stringOf } from '../../../lib/parse';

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
interface ImageFeatureSettings {
  /** Format images are saved in */
  imageFormat: ImageFormat;
  /** Last-used options (image mode starts from these) */
  imageDefaults: ImageDefaults;
  /** Write how an image made here was made (prompt, settings) into the copy the user downloads */
  downloadParameters: boolean;
  /** Let chat models create images with the generate_image tool */
  imageTool: boolean;
  /** Tag suggestions while an image prompt is typed */
  tagSuggestions: TagSuggestions;
}
const DEFAULT_IMAGE_SETTINGS: ImageFeatureSettings = {
  imageFormat: 'webp',
  imageDefaults: { providerId: '', model: '', size: '', aspectRatio: '1:1', variants: 1, style: '', negativePrompt: '', enhancePrompt: false, seed: '', qualityTags: true, qualityTagsByFamily: {}, strength: 0.6, styleStrength: 0.5, extras: {} },
  downloadParameters: true,
  imageTool: true,
  tagSuggestions: 'auto'
};

/** Image mode's options as stored, each missing or of another type as its default */
function imageDefaultsOf(v: unknown): ImageDefaults {
  const f = fieldsOf(v);
  const d = DEFAULT_IMAGE_SETTINGS.imageDefaults;
  return {
    providerId: stringOf(f.providerId) ?? d.providerId,
    model: stringOf(f.model) ?? d.model,
    size: stringOf(f.size) ?? d.size,
    aspectRatio: stringOf(f.aspectRatio) ?? d.aspectRatio,
    variants: finiteOf(f.variants) ?? d.variants,
    style: stringOf(f.style) ?? d.style,
    negativePrompt: stringOf(f.negativePrompt) ?? d.negativePrompt,
    enhancePrompt: booleanOf(f.enhancePrompt) ?? d.enhancePrompt,
    seed: stringOf(f.seed) ?? d.seed,
    qualityTags: booleanOf(f.qualityTags) ?? d.qualityTags,
    qualityTagsByFamily: qualityTagsByFamilyOf(f.qualityTagsByFamily),
    strength: finiteOf(f.strength) ?? d.strength,
    styleStrength: finiteOf(f.styleStrength) ?? d.styleStrength,
    extras: recordOf(f.extras, parseImageExtras)
  };
}

/** The image settings as stored, each missing or of another type as its default */
function imageSettingsOf(v: unknown): ImageFeatureSettings {
  const f = fieldsOf(v);
  const d = DEFAULT_IMAGE_SETTINGS;
  return {
    imageFormat: isOneOf(IMAGE_FORMATS, f.imageFormat) ? f.imageFormat : d.imageFormat,
    imageDefaults: imageDefaultsOf(f.imageDefaults),
    downloadParameters: booleanOf(f.downloadParameters) ?? d.downloadParameters,
    imageTool: booleanOf(f.imageTool) ?? d.imageTool,
    tagSuggestions: isOneOf(TAG_SUGGESTIONS, f.tagSuggestions) ? f.tagSuggestions : d.tagSuggestions
  };
}

// Sealed: image mode's last options hold the user's own text (the negative prompt)
export const imageSettings = defineFeatureSettings('images', imageSettingsOf, { sealed: true });

/** Image mode's options */
export const imageDefaults = computed((): ImageDefaults => imageSettings.value.value.imageDefaults);

/** The aspect ratios offered for models sized by width and height, and to generate_image */
export const ASPECTS = ['1:1', '4:3', '3:4', '16:9', '9:16'];


export async function setImageDefaults(patch: Partial<ImageDefaults>) {
  await imageSettings.save({ imageDefaults: { ...imageDefaults.value, ...patch } });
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
