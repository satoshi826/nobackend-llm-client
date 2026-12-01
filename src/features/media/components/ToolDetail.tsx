// The generate_image tool's card: its approval note, the full request (before it runs and after), and the images
import type { ToolPart } from '../../../components/extensions';
import { Disclosure, cx } from '../../../components/ui';
import { MediaGrid } from '../../../components/media/Thumb';
import { conversations, currentConv, messages } from '../../../state/conversations';
import { formatUsd } from '../../../lib/i18n';
import { useEffect, useState } from 'preact/hooks';
import type { ImageReference } from '../records';
import { currentImageModel, imageModelFor, privacyLabelOf } from '../image/models';
import { estimateCost } from '../image/cost';
import { toolParams, toolReferenceIds } from '../image/tool';
import { referenceMax, referenceRole, referencesUnpriced } from '../image/providers/common';
import { RequestReferences } from './References';
import { imageProviderOf } from '../image/providers/types';
import { sentPrompt } from '../image/presets';
import type { ImageToolDetails, ImageToolRequest } from '../image/tool';
import { extrasText, t } from '../image/messages';

/** Approval card note for generate_image: model, who sees the prompt, and the estimated price with the images it names */
export function imageToolNote(p: ToolPart): string {
  const m = currentImageModel.value;
  if (!m) return t('tool.noteNoModel');
  const role = referenceRole(m) ?? 'content';
  const refs = ((p.input ?? {}) as { reference_images?: string[] }).reference_images?.map((fileId): ImageReference => ({ fileId, role })) ?? [];
  const req = { ...toolParams(currentConv.value, {}), ...(refs.length ? { references: refs } : {}) };
  // Unknown when what the references add is
  const cost = referencesUnpriced(req, m) ? undefined : estimateCost(req);
  const params = { model: m.name, privacy: privacyLabelOf(m).label || (imageProviderOf(m.providerId)?.label ?? '') };
  return cost !== undefined ? t('tool.noteCost', { ...params, cost: formatUsd(cost) }) : t('tool.noteCostUnknown', params);
}


/** The reference images a call will send, as the model named them (by path); undefined while they are looked up */
function usePlannedReferences(refs: string[] | undefined): ImageReference[] | undefined {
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
  const role = referenceRole(currentImageModel.value) ?? 'content';
  return ids?.map((fileId) => ({ fileId, role }));
}

/** The full request of a generate_image call: before it runs (what it will send) and after (what was sent and its cost) */
function ToolRequestDetails({ p, ran }: { p: ToolPart; ran?: ImageToolRequest & { model: string } }) {
  const conv = conversations.value.find((c) => c.id === currentConv.value.id) ?? currentConv.value;
  const input = (p.input ?? {}) as { prompt?: string; negative_prompt?: string; aspect_ratio?: string; reference_images?: string[] };
  const planned = usePlannedReferences(ran ? undefined : input.reference_images);
  let req: ImageToolRequest & { model: string };
  if (ran) req = ran;
  else {
    const params = toolParams(conv, input);
    const m = imageModelFor(conv);
    req = {
      model: m?.name ?? params.model,
      provider: imageProviderOf(params.providerId)?.label ?? params.providerId,
      prompt: sentPrompt(params),
      negativePrompt: params.negativePrompt,
      aspectRatio: params.aspectRatio,
      resolution: params.resolution,
      size: params.size,
      references: planned,
      extra: params.extra,
      // Unknown when what the references add is (billed by tokens or by size, or not listed)
      costUsd: referencesUnpriced({ ...params, references: planned }, m) ? undefined : estimateCost({ ...params, references: planned }),
      costEstimated: true
    };
  }
  const cost = req.costUsd === undefined ? t('detail.costUnknown') : req.costEstimated ? t('detail.costEstimated', { cost: formatUsd(req.costUsd) }) : t('detail.costReported', { cost: formatUsd(req.costUsd) });
  const row = (label: string, value: string | undefined, pre = false) =>
    value ? (
      <div class="grid gap-0.5 sm:grid-cols-[8rem_1fr] sm:gap-2">
        <dt class="text-muted">{label}</dt>
        <dd class={cx('min-w-0 text-ink', pre && 'whitespace-pre-wrap break-words')}>{value}</dd>
      </div>
    ) : null;
  return (
    <Disclosure class="border-t border-line px-3 py-2" defaultOpen={!ran && p.state === 'approval-requested'} summary={`${t('detail.title')} · ${req.model} · ${cost}`}>
      <dl class="mt-2 space-y-1.5">
        {row(t('detail.model'), `${req.model}（${req.provider}）`)}
        {row(t('detail.prompt'), req.prompt, true)}
        {row(t('detail.negative'), req.negativePrompt, true)}
        {row(t('detail.size'), [req.aspectRatio, req.resolution].filter(Boolean).join(' / ') || req.size)}
        {row(t('extra.group'), extrasText(req.extra))}
        {!!req.references?.length && (
          <div class="grid gap-0.5 sm:grid-cols-[8rem_1fr] sm:gap-2">
            <dt class="text-muted">{t('detail.references')}</dt>
            <dd class="min-w-0">
              <RequestReferences refs={req.references} max={ran ? undefined : referenceMax(imageModelFor(conv)) || undefined} align="start" />
            </dd>
          </div>
        )}
        {row(t('detail.cost'), cost)}
      </dl>
      {!ran && <p class="mt-2 text-faint">{t('detail.planned')}</p>}
    </Disclosure>
  );
}

/** Under a generate_image tool card: the full request (prompt, model, cost), then the images (or the "deleted" note) */
export function ImageToolDetail({ p, owner }: { p: ToolPart; owner?: { conversationId: string; messageId: string } }) {
  // Images without sizes show as squares
  const d = (p.uiDetails ?? {}) as ImageToolDetails;
  const ran = d.request && d.model ? { ...d.request, model: d.model } : undefined;
  return (
    <>
      {(ran || (p.input != null && !p.state.startsWith('output-'))) && <ToolRequestDetails p={p} ran={ran} />}
      {p.state === 'output-available' && d.deleted && !d.fileIds?.length && <p class="border-t border-line px-3 py-2 text-muted">{t('deleted')}</p>}
      {p.state === 'output-available' && !!d.fileIds?.length && owner && (
        <div class="border-t border-line px-3 py-2">
          <MediaGrid files={d.fileIds.map((fileId) => ({ fileId, ...d.sizes?.[fileId] }))} owner={owner} />
        </div>
      )}
    </>
  );
}
