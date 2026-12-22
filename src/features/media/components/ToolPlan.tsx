// What a generate_image call will send, worked out before it runs: the approval card's note and the planned request
import type { ToolPart } from '../../../components/extensions';
import { currentConv, messages } from '../../../state/conversations';
import { formatUsd } from '../../../lib/i18n';
import { useEffect, useState } from 'preact/hooks';
import type { ImageReference } from '../records';
import type { ImageToolInput } from '../image/tool';
import { isRecord, stringOf, stringsOf } from '../../../lib/parse';
import { isUsersImageModel, namedImageModel, privacyLabelOf } from '../image/models';
import { estimateCost } from '../image/cost';
import { toolParams, toolReferenceIds } from '../image/tool-run';
import { referenceMax, referenceRole, referencesUnpriced, type ImageModelInfo } from '../image/providers/common';
import { providerName } from '../state';
import { sentPrompt } from '../image/presets';
import { RequestDetails } from './ToolDetail';
import { t } from '../image/messages';
import { t as tb } from '../image/bookmark-messages';
import { sentences } from '../../../components/messages';

/** What a call asks for, as far as it can be read before it runs (it is checked when it runs) */
function plannedInput(raw: unknown): Partial<ImageToolInput> {
  if (!isRecord(raw)) return {};
  return {
    prompt: stringOf(raw.prompt),
    model: stringOf(raw.model),
    negative_prompt: stringOf(raw.negative_prompt),
    aspect_ratio: stringOf(raw.aspect_ratio),
    reference_images: Array.isArray(raw.reference_images) ? stringsOf(raw.reference_images) : undefined
  };
}

/** The model a call uses (undefined: its name is no usable model's, or the lists are not loaded) */
function plannedModel(name: string | undefined): ImageModelInfo | undefined {
  try {
    return namedImageModel(currentConv.value, name);
  } catch {
    return undefined;
  }
}

/**
 * Approval card note for generate_image: model, who sees the prompt, the estimated price with the images it names, and
 * why it asks when "always allow" does not cover the model
 */
export function imageToolNote(p: ToolPart): string {
  const input = plannedInput(p.input);
  const m = plannedModel(input.model);
  if (!m) return t('tool.noteNoModel');
  const role = referenceRole(m) ?? 'content';
  const refs = input.reference_images?.map((fileId): ImageReference => ({ fileId, role })) ?? [];
  const req = { ...toolParams(m, {}), ...(refs.length ? { references: refs } : {}) };
  // Unknown when what the references add is
  const cost = referencesUnpriced(req, m) ? undefined : estimateCost(req);
  const params = { model: m.name, privacy: privacyLabelOf(m).label || providerName(m.providerId) };
  return sentences(cost !== undefined ? t('tool.noteCost', { ...params, cost: formatUsd(cost) }) : t('tool.noteCostUnknown', params), isUsersImageModel(currentConv.value, input.model) ? '' : tb('tool.noteOther'));
}

/** The reference images a call will send, as the model named them (by path); undefined while they are looked up */
function usePlannedReferences(refs: string[] | undefined, m: ImageModelInfo | undefined): ImageReference[] | undefined {
  const [ids, setIds] = useState<string[]>();
  const key = refs?.join('\n') ?? '';
  useEffect(() => {
    setIds(undefined);
    if (!refs?.length) return;
    let alive = true;
    // Those the call may not send are left out here; it fails on them when it runs
    void Promise.all(refs.map((r) => toolReferenceIds(currentConv.value, messages.value, [r]).then(([id]) => id, () => undefined))).then((found) => alive && setIds(found.filter((x): x is string => !!x)));
    return () => {
      alive = false;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- refs by their text
  }, [key]);
  const role = referenceRole(m) ?? 'content';
  return ids?.map((fileId) => ({ fileId, role }));
}

/** What a generate_image call will send, before it runs */
export function PlannedRequest({ p }: { p: ToolPart }) {
  const input = plannedInput(p.input);
  const m = plannedModel(input.model);
  const references = usePlannedReferences(input.reference_images, m);
  const params = toolParams(m, input);
  const req = {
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
  return <RequestDetails req={req} planned open={p.state === 'approval-requested'} maxReferences={referenceMax(m) || undefined} />;
}
