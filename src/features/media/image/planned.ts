// What a generate_image call will send, worked out before it runs: its request, and what its approval says of it
import type { Conversation } from '../../../lib/db/schema';
import { formatUsd, sentences } from '../../../lib/i18n';
import { isRecord, stringOf, stringsOf } from '../../../lib/parse';
import type { ImageReference } from '../records';
import { providerName } from '../state';
import { t as tb } from './bookmark-messages';
import { estimateCost } from './cost';
import { t } from './messages';
import { isUsersImageModel, loadImageModels, imageModels, namedImageModel, privacyLabelOf } from './models';
import { sentPrompt } from './presets';
import { referenceRole, referencesUnpriced, type ImageModelInfo } from './providers/common';
import type { ImageToolInput, ImageToolRequest } from './tool';
import { requestRows } from './tool-details';
import { plannedSavePath, toolParams } from './tool-run';

/** What a call asks for, as far as it can be read before it runs (it is checked when it runs) */
export function plannedInput(raw: unknown): Partial<ImageToolInput> {
  if (!isRecord(raw)) return {};
  return {
    prompt: stringOf(raw.prompt),
    model: stringOf(raw.model),
    negative_prompt: stringOf(raw.negative_prompt),
    aspect_ratio: stringOf(raw.aspect_ratio),
    path: stringOf(raw.path),
    reference_images: Array.isArray(raw.reference_images) ? stringsOf(raw.reference_images) : undefined
  };
}

/** The model a call uses (undefined: its name is no usable model's, or the lists are not loaded) */
export function plannedModel(conv: Conversation, name: string | undefined): ImageModelInfo | undefined {
  try {
    return namedImageModel(conv, name);
  } catch {
    return undefined;
  }
}

/** The request a call makes with a model, with the reference images found so far */
export function plannedRequest(m: ImageModelInfo | undefined, input: Partial<ImageToolInput>, references: ImageReference[] | undefined): ImageToolRequest & { model: string } {
  const params = toolParams(m, input);
  return {
    model: m?.name ?? input.model ?? params.model,
    provider: providerName(params.providerId),
    prompt: sentPrompt(params),
    negativePrompt: params.negativePrompt,
    aspectRatio: params.aspectRatio,
    resolution: params.resolution,
    size: params.size,
    references,
    extra: params.extra,
    // Unknown when what the references add is (billed by tokens or by size, or not listed)
    costUsd: referencesUnpriced({ ...params, references }, m) ? undefined : estimateCost({ ...params, references }),
    costEstimated: true
  };
}

/** Where a call will save, in words; undefined where it may not (the call fails on it when it runs) */
export const plannedPlace = (conv: Conversation, asked: string | undefined): Promise<string | undefined> =>
  plannedSavePath(conv, asked).then(
    (path) => path ?? t('detail.filesTab'),
    () => undefined
  );

/** The images a call names, one for each: enough to price it */
const namedReferences = (m: ImageModelInfo | undefined, input: Partial<ImageToolInput>) => input.reference_images?.map((fileId): ImageReference => ({ fileId, role: referenceRole(m) ?? 'content' })) ?? [];

/**
 * The approval's note for generate_image: model, who sees the prompt, the estimated price with the images it names, and
 * why it asks when "always allow" does not cover the model
 */
export function imageToolNote(conv: Conversation, raw: unknown): string {
  const input = plannedInput(raw);
  const m = plannedModel(conv, input.model);
  if (!m) return t('tool.noteNoModel');
  const refs = namedReferences(m, input);
  const req = { ...toolParams(m, {}), ...(refs.length ? { references: refs } : {}) };
  // Unknown when what the references add is
  const cost = referencesUnpriced(req, m) ? undefined : estimateCost(req);
  const params = { model: m.name, privacy: privacyLabelOf(m).label || providerName(m.providerId) };
  return sentences(cost !== undefined ? t('tool.noteCost', { ...params, cost: formatUsd(cost) }) : t('tool.noteCostUnknown', params), isUsersImageModel(conv, input.model) ? '' : tb('tool.noteOther'));
}

/** All a call will send, in words: its request row by row, the images as the model named them, where it saves, and the note */
export async function imageCallInWords(conv: Conversation, raw: unknown): Promise<{ rows: { label: string; value: string }[]; note: string }> {
  if (!imageModels.value.length) await loadImageModels();
  const input = plannedInput(raw);
  const m = plannedModel(conv, input.model);
  const refs = input.reference_images ?? [];
  const rows = requestRows(plannedRequest(m, input, namedReferences(m, input)));
  const place = await plannedPlace(conv, input.path);
  return { rows: [...rows, ...(refs.length ? [{ label: t('detail.references'), value: refs.join('\n') }] : []), ...(place ? [{ label: t('detail.saveTo'), value: place }] : [])], note: imageToolNote(conv, raw) };
}
