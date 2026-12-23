// What an image request asks for: the options set (image mode's), as its model takes them
import type { ImageParams, ImageReference } from '../records';
import { modelRef } from '../state';
import { qualityTagsAdded } from './presets';
import { extrasFor, hasOption, sizeOf, type ImageModelInfo } from './providers/common';
import { imageDefaults, imageSettings } from './settings';

/** The quality tags for a model's family, when the user keeps them on */
function qualityTagsFor(m: ImageModelInfo | undefined): ImageParams['qualityTags'] {
  return m?.family && imageDefaults.value.qualityTags ? qualityTagsAdded(m.family, imageDefaults.value.qualityTagsByFamily) : undefined;
}

/**
 * Parameters for a new request with a model, image mode's options (options the model lacks are left out) and the
 * reference images given
 */
export function paramsWith(m: ImageModelInfo | undefined, prompt: string, references: ImageReference[] = []): ImageParams {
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
