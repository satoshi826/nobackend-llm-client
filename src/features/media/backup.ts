// Image and video fields of messages as a backup brings them in (registered with lib/db/export.ts): only well-formed
// ones are kept. A conversation's image and video modes are not carried over.
import type { MessageCleaner } from '../../lib/db/message-cleaners';
import { finiteOf, isOneOf, isRecord, stringOf } from '../../lib/parse';
import type { ImageExtras, ImageParams, ImageReference, ImageResult, VideoParams, VideoResult } from './records';

export const cleanMediaFields: MessageCleaner = (m) => ({
  imageRequest: cleanImageParams(m.imageRequest),
  videoRequest: cleanVideoParams(m.videoRequest),
  video: cleanVideo(m.video),
  image: cleanImage(m.image)
});

/** A finished video answer (a job still running is not carried over: it belongs to this browser's wait) */
function cleanVideo(x: unknown): VideoResult | undefined {
  const params = isRecord(x) ? cleanVideoParams(x.params) : undefined;
  if (!isRecord(x) || !params) return undefined;
  return { params, costUsd: cost(x.costUsd), costEstimated: !!x.costEstimated || undefined };
}

function cleanImage(x: unknown): ImageResult | undefined {
  const params = isRecord(x) ? cleanImageParams(x.params) : undefined;
  if (!isRecord(x) || !params) return undefined;
  return {
    params,
    seed: finiteOf(x.seed),
    blurred: !!x.blurred || undefined,
    violations: Number(x.violations) || undefined,
    enhancedPrompt: stringOf(x.enhancedPrompt),
    costUsd: cost(x.costUsd),
    costEstimated: !!x.costEstimated || undefined
  };
}

const IMAGE_OPS = ['generate', 'upscale', 'remove-bg'] as const;

/** Keep only well-formed image request fields */
function cleanImageParams(x: unknown): ImageParams | undefined {
  if (!isRecord(x) || !isOneOf(IMAGE_OPS, x.op) || typeof x.providerId !== 'string') return undefined;
  const tags = isRecord(x.qualityTags) ? x.qualityTags : undefined;
  return {
    op: x.op,
    providerId: x.providerId,
    model: stringOf(x.model) ?? '',
    prompt: stringOf(x.prompt) ?? '',
    qualityTags: tags && typeof tags.text === 'string' && isOneOf(['start', 'end'], tags.at) ? { text: tags.text, at: tags.at } : undefined,
    negativePrompt: stringOf(x.negativePrompt),
    size: stringOf(x.size),
    aspectRatio: stringOf(x.aspectRatio),
    resolution: stringOf(x.resolution),
    variants: Math.min(4, Math.max(1, Number(x.variants) || 1)),
    style: stringOf(x.style),
    seed: finiteOf(x.seed),
    enhancePrompt: !!x.enhancePrompt || undefined,
    safeMode: x.safeMode !== false,
    format: isOneOf(['png', 'jpeg'], x.format) ? x.format : 'webp',
    sourceFileId: stringOf(x.sourceFileId),
    scale: x.scale === 4 ? 4 : x.scale === 2 ? 2 : undefined,
    references: cleanReferences(x.references),
    strength: between(x.strength, 0, 1),
    styleStrength: between(x.styleStrength, 0.1, 1),
    extra: cleanExtras(x.extra)
  };
}

/** An image request's own settings: the known ones, each of its type (left out when none is) */
function cleanExtras(x: unknown): ImageExtras | undefined {
  if (!isRecord(x)) return undefined;
  const out: ImageExtras = {};
  const set = <K extends keyof ImageExtras>(k: K, v: ImageExtras[K]) => {
    if (v !== undefined) out[k] = v;
  };
  set('steps', finiteOf(x.steps));
  set('guidance', finiteOf(x.guidance));
  set('quality', stringOf(x.quality));
  set('background', stringOf(x.background));
  set('compression', between(x.compression, 0, 100));
  set('promptRewrite', typeof x.promptRewrite === 'boolean' ? x.promptRewrite : undefined);
  set('moderation', stringOf(x.moderation));
  return Object.keys(out).length ? out : undefined;
}

/** An image request's reference images: file ids with their role, at most 16 */
function cleanReferences(x: unknown): ImageReference[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const out = x
    .flatMap((r: unknown): ImageReference[] => (isRecord(r) && typeof r.fileId === 'string' && isOneOf(['content', 'style'], r.role) ? [{ fileId: r.fileId, role: r.role }] : []))
    .slice(0, 16);
  return out.length ? out : undefined;
}

function cleanVideoParams(x: unknown): VideoParams | undefined {
  if (!isRecord(x) || typeof x.providerId !== 'string' || typeof x.model !== 'string' || !(Number(x.duration) > 0)) return undefined;
  return {
    providerId: x.providerId,
    model: x.model,
    prompt: stringOf(x.prompt) ?? '',
    duration: Number(x.duration),
    resolution: stringOf(x.resolution),
    aspectRatio: stringOf(x.aspectRatio),
    audio: x.audio === true || undefined,
    startFileId: stringOf(x.startFileId),
    endFileId: stringOf(x.endFileId),
    seed: typeof x.seed === 'number' && Number.isInteger(x.seed) ? x.seed : undefined,
    negativePrompt: stringOf(x.negativePrompt)
  };
}

const cost = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
const between = (v: unknown, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined);
