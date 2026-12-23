// What a generate_image call keeps on its card, read back from a stored message (or one a backup brought in), and its
// request in words
import { finiteOf, isRecord, stringOf, stringsOf } from '../../../lib/parse';
import { parseImageExtras, parseImageReferences } from '../records';
import { extrasText, t } from './messages';
import type { ImageSizes, ImageToolDetails, ImageToolRequest } from './tool';


function parseSizes(x: unknown): ImageSizes | undefined {
  if (!isRecord(x)) return undefined;
  const out: ImageSizes = {};
  for (const [fileId, s] of Object.entries(x)) {
    if (isRecord(s) && typeof s.width === 'number' && typeof s.height === 'number') out[fileId] = { width: s.width, height: s.height };
  }
  return out;
}

function parseRequest(x: unknown): ImageToolRequest | undefined {
  if (!isRecord(x) || typeof x.provider !== 'string' || typeof x.prompt !== 'string') return undefined;
  return {
    provider: x.provider,
    prompt: x.prompt,
    negativePrompt: stringOf(x.negativePrompt),
    aspectRatio: stringOf(x.aspectRatio),
    resolution: stringOf(x.resolution),
    size: stringOf(x.size),
    references: parseImageReferences(x.references),
    extra: parseImageExtras(x.extra),
    costUsd: finiteOf(x.costUsd),
    costEstimated: x.costEstimated === true || undefined
  };
}

/** A card's details (empty when there are none) */
export function parseImageToolDetails(x: unknown): ImageToolDetails {
  if (!isRecord(x)) return {};
  return {
    fileIds: Array.isArray(x.fileIds) ? stringsOf(x.fileIds) : undefined,
    sizes: parseSizes(x.sizes),
    deleted: x.deleted === true || undefined,
    model: stringOf(x.model),
    blurred: x.blurred === true || undefined,
    request: parseRequest(x.request)
  };
}

/** What a request sends, row by row (without its images) */
export const requestRows = (req: ImageToolRequest & { model: string }): { label: string; value: string }[] =>
  [
    { label: t('detail.model'), value: `${req.model}（${req.provider}）` },
    { label: t('detail.prompt'), value: req.prompt },
    { label: t('detail.negative'), value: req.negativePrompt },
    { label: t('detail.size'), value: [req.aspectRatio, req.resolution].filter(Boolean).join(' / ') || req.size },
    { label: t('extra.group'), value: extrasText(req.extra) }
  ].flatMap(({ label, value }) => (value ? [{ label, value }] : []));
