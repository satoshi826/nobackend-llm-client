// Image and video fields of messages as a backup brings them in (registered with lib/db/export.ts): only well-formed
// ones are kept. A conversation's image and video modes are not carried over.
import type { MessageCleaner } from '../../lib/db/message-cleaners';
import { finiteOf, isOneOf, isRecord } from '../../lib/parse';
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
    enhancedPrompt: str(x.enhancedPrompt),
    costUsd: cost(x.costUsd),
    costEstimated: !!x.costEstimated || undefined
  };
}

const IMAGE_OPS = ['generate', 'upscale', 'remove-bg'] as const;

/** Keep only well-formed image request fields */
function cleanImageParams(x: unknown): ImageParams | undefined {
  if (!isRecord(x) || !isOneOf(IMAGE_OPS, x.op) || !isStr(x.providerId)) return undefined;
  const tags = isRecord(x.qualityTags) ? x.qualityTags : undefined;
  return {
    op: x.op,
    providerId: x.providerId,
    model: str(x.model) ?? '',
    prompt: str(x.prompt) ?? '',
    qualityTags: tags && isStr(tags.text) && isOneOf(['start', 'end'], tags.at) ? { text: tags.text, at: tags.at } : undefined,
    negativePrompt: str(x.negativePrompt),
    size: str(x.size),
    aspectRatio: str(x.aspectRatio),
    resolution: str(x.resolution),
    variants: Math.min(4, Math.max(1, Number(x.variants) || 1)),
    style: str(x.style),
    seed: finiteOf(x.seed),
    enhancePrompt: !!x.enhancePrompt || undefined,
    safeMode: x.safeMode !== false,
    format: isOneOf(['png', 'jpeg'], x.format) ? x.format : 'webp',
    sourceFileId: str(x.sourceFileId),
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
  set('quality', str(x.quality));
  set('background', str(x.background));
  set('compression', between(x.compression, 0, 100));
  set('promptRewrite', typeof x.promptRewrite === 'boolean' ? x.promptRewrite : undefined);
  set('moderation', str(x.moderation));
  return Object.keys(out).length ? out : undefined;
}

/** An image request's reference images: file ids with their role, at most 16 */
function cleanReferences(x: unknown): ImageReference[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const out = x
    .flatMap((r: unknown): ImageReference[] => (isRecord(r) && isStr(r.fileId) && isOneOf(['content', 'style'], r.role) ? [{ fileId: r.fileId, role: r.role }] : []))
    .slice(0, 16);
  return out.length ? out : undefined;
}

function cleanVideoParams(x: unknown): VideoParams | undefined {
  if (!isRecord(x) || !isStr(x.providerId) || !isStr(x.model) || !(Number(x.duration) > 0)) return undefined;
  return {
    providerId: x.providerId,
    model: x.model,
    prompt: str(x.prompt) ?? '',
    duration: Number(x.duration),
    resolution: str(x.resolution),
    aspectRatio: str(x.aspectRatio),
    audio: x.audio === true || undefined,
    startFileId: str(x.startFileId),
    endFileId: str(x.endFileId),
    seed: typeof x.seed === 'number' && Number.isInteger(x.seed) ? x.seed : undefined,
    negativePrompt: str(x.negativePrompt)
  };
}

const isStr = (x: unknown): x is string => typeof x === 'string';
const str = (v: unknown) => (isStr(v) ? v : undefined);
const cost = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
const between = (v: unknown, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined);
