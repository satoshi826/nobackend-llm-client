// Image and video fields of messages as a backup brings them in (registered with lib/db/export.ts): only well-formed
// ones are kept. A conversation's image and video modes are not carried over.
import type { MessageRecord } from '../../lib/db/schema';
import type { MessageCleaner } from '../../lib/db/export';
import { editAsGeneration } from '../../lib/db/convert';
import type { ImageExtras, ImageParams, ImageReference, VideoParams } from './records';

export const cleanMediaFields: MessageCleaner = (m: any): Partial<MessageRecord> => ({
  imageRequest: cleanImageParams(m.imageRequest),
  videoRequest: cleanVideoParams(m.videoRequest),
  // A finished video answer (a job still running is not carried over: it belongs to this browser's wait)
  video: m.video && cleanVideoParams(m.video.params)
    ? {
        params: cleanVideoParams(m.video.params)!,
        costUsd: cost(m.video.costUsd),
        costEstimated: !!m.video.costEstimated || undefined
      }
    : undefined,
  image: m.image && cleanImageParams(m.image.params)
    ? {
        params: cleanImageParams(m.image.params)!,
        seed: Number.isFinite(m.image.seed) ? m.image.seed : undefined,
        blurred: !!m.image.blurred || undefined,
        violations: Number(m.image.violations) || undefined,
        enhancedPrompt: str(m.image.enhancedPrompt),
        costUsd: cost(m.image.costUsd),
        costEstimated: !!m.image.costEstimated || undefined
      }
    : undefined
});

/** Keep only well-formed image request fields */
function cleanImageParams(raw: any): ImageParams | undefined {
  // Development only, goes before the first release: an edit by instructions saved before is a generation from its image
  const x = editAsGeneration(raw);
  if (!x || typeof x !== 'object' || !['generate', 'upscale', 'remove-bg'].includes(x.op) || !isStr(x.providerId)) return undefined;
  return {
    op: x.op,
    providerId: x.providerId,
    model: str(x.model) ?? '',
    prompt: str(x.prompt) ?? '',
    qualityTags: isStr(x.qualityTags?.text) && (x.qualityTags.at === 'start' || x.qualityTags.at === 'end') ? { text: x.qualityTags.text, at: x.qualityTags.at } : undefined,
    negativePrompt: str(x.negativePrompt),
    size: str(x.size),
    aspectRatio: str(x.aspectRatio),
    resolution: str(x.resolution),
    variants: Math.min(4, Math.max(1, Number(x.variants) || 1)),
    style: str(x.style),
    seed: Number.isFinite(x.seed) ? x.seed : undefined,
    enhancePrompt: !!x.enhancePrompt || undefined,
    safeMode: x.safeMode !== false,
    format: x.format === 'png' || x.format === 'jpeg' ? x.format : 'webp',
    sourceFileId: str(x.sourceFileId),
    scale: x.scale === 4 ? 4 : x.scale === 2 ? 2 : undefined,
    references: cleanReferences(x.references),
    strength: between(x.strength, 0, 1),
    styleStrength: between(x.styleStrength, 0.1, 1),
    extra: cleanExtras(x.extra)
  };
}

/** An image request's own settings: the known ones, each of its type (left out when none is) */
function cleanExtras(x: any): ImageExtras | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const out: ImageExtras = {
    steps: num(x.steps),
    guidance: num(x.guidance),
    quality: str(x.quality),
    background: str(x.background),
    compression: between(x.compression, 0, 100),
    promptRewrite: typeof x.promptRewrite === 'boolean' ? x.promptRewrite : undefined,
    moderation: str(x.moderation)
  };
  const kept = Object.entries(out).filter(([, v]) => v !== undefined);
  return kept.length ? (Object.fromEntries(kept) as ImageExtras) : undefined;
}

/** An image request's reference images: file ids with their role, at most 16 */
function cleanReferences(x: unknown): ImageReference[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const out = x.filter((r: any) => isStr(r?.fileId) && (r.role === 'content' || r.role === 'style')).slice(0, 16).map((r: any): ImageReference => ({ fileId: r.fileId, role: r.role }));
  return out.length ? out : undefined;
}

function cleanVideoParams(x: any): VideoParams | undefined {
  if (!x || typeof x !== 'object' || !isStr(x.providerId) || !isStr(x.model) || !(Number(x.duration) > 0)) return undefined;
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
